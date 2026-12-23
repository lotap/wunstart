import {
	RECOVERY_ANCHOR_RETENTION_WINDOW,
	RECOVERY_CODE_EXPIRATION,
	RECOVERY_CODE_LENGTH,
	RECOVERY_RESEND_FLOOR,
	RECOVERY_WINDOW,
} from '#/db/models/email-change-recoveries/consts.ts'
import {PASSCODE_EXPIRATION} from '#/db/models/email-verifications/consts.ts'
import {
	REFRESH_GRACE_SECONDS,
	SESSION_ABSOLUTE_EXPIRATION_DAYS,
	SESSION_EXPIRATION_DAYS,
} from '#/db/models/sessions/consts.ts'
import {
	TRUSTED_SOURCE_MAX_PER_USER,
	TRUSTED_SOURCE_WINDOW,
} from '#/db/models/trusted-sources/consts.ts'
/**
 * Policy prose: the table or code owns the details; state the invariant and
 * link. Name the code path behind a behavioral claim.
 * Rules: .agents/skills/wunstart/references/docs.md § Policy prose.
 */
import {
	RESTORE_CODE_EXPIRATION,
	RESTORE_CODE_LENGTH,
	RESTORE_RESEND_FLOOR,
	RESTORE_WINDOW,
} from '#/db/models/user-restore-grants/consts.ts'
import {ANON_COOKIE_WEEKS} from '#/db/ops/auth/anons/consts.ts'
import {SUDO_EXPIRATION_WINDOW} from '#/db/ops/auth/consts.ts'
import {PASSCODE_MAX_ATTEMPTS_PER_CODE} from '#/db/ops/auth/strategies/email/consts.ts'
import {ACCESS_TOKEN_EXPIRATION_MILLISECONDS} from '#/db/ops/auth/tokens/consts.ts'

import {PanelLink, PanelReferences} from '../../doc-links.tsx'
import {InlineCode, PanelHeader, PanelList, PanelRow, PanelSection, Prose} from '../../doc-ui.tsx'
import {FeatureFlows, type FeatureFlow} from '../feature-blocks.tsx'

/** Access token lifetime in minutes for the sessions table. */
const accessTokenMinutes = ACCESS_TOKEN_EXPIRATION_MILLISECONDS / 60_000

/** Sudo lease lifetime in minutes for the sudo section. */
const sudoMinutes = SUDO_EXPIRATION_WINDOW / 60_000

/** Absolute session cap copy; `null` means the cap is disabled. */
const absoluteSessionCap =
	SESSION_ABSOLUTE_EXPIRATION_DAYS === null
		? 'It has no absolute cap.'
		: `It also has a ${SESSION_ABSOLUTE_EXPIRATION_DAYS}-day absolute cap measured from creation.`

const requestPasscodeChart = (formPath: string) => `flowchart LR
  form(["${formPath}"]) -->|"email + intent"| fn["handleEmailRequestPasscode"]
  fn -->|"middleware"| rl["requireAnon · rateLimit"] -->|"runOp"| op["emailRequestPasscode"]
  fn -->|"runOp · if unregistered"| chk["checkEmailRequestPasscodeAccess"]
  chk -->|"allowed"| reg["registerAnon"] -->|"insert"| anons[("anons")]
  chk -->|"refused · 429"| logs[("activities · bans")]
  reg -->|"log"| logs
  reg -.->|"registered anon · Set-Cookie"| cookie[/"anon cookie"/]
  op -->|"pre-check"| logs
  op -->|"anon liveness"| anons
  op -->|"lookup recipient"| users[("users")]
  op -->|"upsert code"| verifications[("email_verifications")]
  op -->|"hash code"| hash{{"AuthHasher DO"}}
  op -->|"send"| mail{{"EmailService"}}
  op -->|"send fails · best-effort"| failedArchive[("email_verifications_archive")]
  op -->|"log"| logs`

const verifyPasscodeChart = (formPath: string) => `flowchart LR
  form(["${formPath}"]) -->|"email + passcode"| fn["handleEmailVerifyPasscode"]
  fn -->|"requireAnonRegistered + rate limit"| mw["requireAnonRegistered · rateLimit"] -->|"runOp"| op["emailVerifyPasscode"]
  op -->|"pre-check"| logs[("activities · bans")]
  op -->|"lookup / create"| account[("users · sessions · trusted_sources")]
  op -->|"upsert row"| attempts[("auth_attempts")]
  op -->|"verify code"| verifications[("email_verifications")]
  op -->|"count attempt"| retry["count row attempt · archive at max attempts"]
  op -->|"verify hash"| hash{{"AuthHasher DO"}}
  op -->|"burn code"| archive[("email_verifications_archive")]
  op -->|"create session"| sessions[("sessions")]
  op -->|"retire anon"| anons[("anons · anons_archive")]
  op -->|"access JWE"| secrets{{"authLayer secrets"}}
  op -->|"notify existing"| mail{{"EmailService"}}
  op -->|"log"| logs
  fn -.->|"Set-Cookie: access + refresh · clear anon"| cookie[/"auth cookies"/]`

const passwordSignInChart = `flowchart LR
  form(["/sign-in"]) -->|"email + password"| fn["handlePasswordSignIn"]
  fn -->|"requireAnon + rate limit"| mw["requireAnon · rateLimit"] -->|"runOp"| op["passwordSignIn"]
  op -->|"pre-check"| logs[("activities · bans")]
  op -->|"lookup"| users[("users · trusted_sources")]
  op -.->|"passwordRehash handoff"| rehash["rehashPasswordInBackground · CAS update hash"] --> users
  op -->|"upsert row"| attempts[("auth_attempts")]
  op -->|"verify password"| hash{{"AuthHasher DO"}}
  op -->|"access JWE"| secrets{{"authLayer secrets"}}
  op -->|"create session"| sessions[("sessions")]
  op -->|"retire anon"| anons[("anons · anons_archive")]
  op -->|"notify"| mail{{"EmailService"}}
  op -->|"log"| logs
  fn -.->|"Set-Cookie: access + refresh · clear anon"| cookie[/"auth cookies"/]`

const verifyAccessChart = `flowchart LR
  request(["HTTP request"]) -->|"auth middleware"| verify["verifyAuth"]
  cookie[/"access + refresh cookies"/] -->|"JWE + JWS"| verify
  verify -->|"runOp"| op["verifyAccess"]
  op -->|"decrypt access · verify refresh pair"| secrets{{"authLayer secrets"}}
  op -->|"userId · sudoExpiresAt"| context["server fn context"]`

const refreshChart = `flowchart LR
  request(["HTTP request"]) -->|"invalid access"| verify["verifyAuth"]
  cookie[/"refresh cookie"/] -->|"JWS"| verify
  verify -->|"runOp"| op["refresh"]
  op -->|"load session"| sessions[("sessions")]
  op -->|"pre-check IP only"| logs[("activities · bans")]
  op -->|"current generation"| rotate["verify nonce · CAS rotate"]
  rotate -->|"new access + refresh"| nextCookie[/"access + refresh cookies"/]
  op -->|"one generation behind"| grace["grace replay"] -->|"new tokens"| nextCookie
  op -->|"older / expired grace"| revoke["revoke session"] -->|"notify"| mail{{"EmailService"}}
  op -->|"invalid / future"| clear["verifyAuth clears both cookies"]
  op -->|"log"| logs
  verify -->|"refresh ok"| context["server fn context"]`

const signOutChart = `flowchart LR
  menu(["/settings · user menu"]) -->|"this device"| outFn["handleSignOut"] --> authOut["requireAuth · signOutRateLimit"] -->|"runOp"| outOp["signOut"]
  outOp -->|"refresh JWS"| secrets{{"authLayer secrets"}}
  outOp -->|"read · verify nonce"| active[("sessions")]
  outOp -->|"archive"| sessions[("sessions_archive")]
  outOp -->|"fresh anon token"| anon["generateAnonToken"]
  outOp -->|"log"| logs[("activities · bans")]
  outFn -.->|"refresh in · clear auth · set anon"| cookie[/"Set-Cookie"/]
  menu -->|"all devices"| allFn["handleSignOutAll"] --> authAll["requireAuth · signOutRateLimit"] -->|"runOp"| allOp["signOutAll"]
  allOp -->|"refresh JWS"| secrets
  allOp -->|"live session · user binding · nonce"| active
  allOp -->|"bump generation"| users[("users")]
  allOp -->|"archive by user"| sessions
  allOp -->|"retire passcodes"| verifications[("email_verifications · email_verifications_archive")]
  allOp -->|"fresh anon token"| anon
  allOp -->|"log"| logs
  allFn -.->|"refresh in · clear auth · set anon"| cookie`

const passwordChangeChart = `flowchart LR
  form(["/settings"]) -->|"current password"| reverifyFn["handlePasswordReverify"]
  reverifyFn -->|"requireAuth + rate limit"| mw1["requireAuth · rateLimit"] -->|"runOp"| reverifyOp["passwordReverify"]
  reverifyOp -->|"pre-check"| logs[("activities · bans")]
  reverifyOp -->|"verify / rehash"| users[("users")]
  reverifyOp -->|"verify / rehash"| hash{{"AuthHasher DO"}}
  reverifyOp -->|"fresh sudo · access JWE"| access[/"access cookie"/]
  reverifyOp -->|"log"| logs
  form -->|"new password"| changeFn["handlePasswordChange · strength check"]
  changeFn -->|"requireAuth + rate limit"| mw2["requireAuth · rateLimit"] -->|"runOp"| changeOp["passwordChange"]
  changeOp -->|"pre-check · live session · sudo"| logs
  changeOp -->|"update hash · bump generation"| users
  changeOp -->|"hash new password"| hash
  changeOp -->|"retire passcodes"| verifications[("email_verifications · email_verifications_archive")]
  changeOp -->|"sign out other sessions on → archive other sessions"| sessionArchive[("sessions · sessions_archive")]
  changeOp -->|"same condition → reissue current session + access token"| access
  changeOp -->|"confirm"| mail{{"EmailService"}}
  changeOp -->|"log"| logs
  changeFn -.->|"sign out other sessions on → reissued pair + fresh sudo"| access`

const emailChangeChart = `flowchart LR
  settings(["/settings"]) -->|"new email"| reqFn["handleEmailRequestPasscodeForEmailChange"]
  reqFn -->|"requireAuth + rate limit"| mw["requireAuth · rateLimit"] -->|"runOp"| reqOp["emailRequestPasscode"]
  reqOp -->|"account allowance · upsert code · send"| mail{{"EmailService"}}
  settings -->|"new email + passcode"| changeFn["handleEmailChange"]
  changeFn -->|"requireAuth + rate limit"| mw2["requireAuth · rateLimit"] -->|"runOp"| changeOp["emailChange"]
  changeOp -->|"sudo · live session · IP pre-check · account allowance"| verify["verify passcode"]
  changeOp -->|"update email · bump generation"| users[("users")]
  changeOp -->|"sign out other sessions on → reissue current device"| access[/"auth cookies"/]
  changeOp -->|"retire passcodes"| verifications[("email_verifications · email_verifications_archive")]
  changeOp -->|"arm · keep · clear anchor"| anchors[("email_change_recoveries · email_change_recoveries_archive")]
  changeOp -->|"notify"| mail
  changeOp -->|"log"| logs[("activities · bans")]`

const recoverEmailChart = `flowchart LR
  page(["/recover-email"]) -->|"email + recovery code"| fn["handleRecoverEmailChange"]
  fn -->|"requireAnon + rate limit"| mw["requireAnon · rateLimit"] -->|"runOp"| op["recoverEmailChange"]
  op -->|"pre-check · allowance"| logs[("activities · bans · auth_attempts")]
  op -->|"lookup anchor"| anchors[("email_change_recoveries")]
  op -->|"verify code"| hash{{"AuthHasher DO"}}
  op -->|"restore email · clear password · bump generation"| users[("users")]
  op -->|"archive all sessions"| sessions[("sessions · sessions_archive")]
  op -->|"retire passcodes"| verifications[("email_verifications · email_verifications_archive")]
  op -->|"archive anchor"| archive[("email_change_recoveries_archive")]
  op -->|"notify"| mail{{"EmailService"}}
  op -->|"log"| logs
  page -->|"resend"| resendFn["handleResendEmailChangeRecovery"]
  resendFn -->|"requireAnon + rate limit"| resendMw["requireAnon · rateLimit"] -->|"runOp"| resendOp["resendEmailChangeRecovery"]
  resendOp -->|"rotate code"| anchors
  resendOp -->|"send code"| mail
  resendOp -->|"log"| logs`

const removeAccountChart = `flowchart LR
  settings(["/settings"]) -->|"remove"| fn["handleRemoveUser"]
  fn -->|"requireAuth + rate limit → runOp"| op["removeUser"]
  op -->|"sudo · live session · pre-check"| logs[("activities · bans")]
  op -->|"hash codes"| hash{{"AuthHasher DO"}}
  op -->|"archive"| archive[("users → users_archive")]
  op -->|"cascade"| cascade[("sessions · email_verifications · email_change_recoveries · trusted_sources + archive · activities · bans + their archives · anons_archive")]
  op -->|"insert grants"| grants[("user_restore_grants")]
  op -->|"notify"| mail{{"EmailService"}}
  op -->|"fresh Anon token"| anon["generateAnonToken"]
  op -->|"log"| logs
  fn -.->|"clear auth · set anon"| cookie[/"anon cookie"/]`

const restoreUserChart = `flowchart LR
  notice(["removal notice"]) -->|"grant id + code"| page(["/reactivate-account/$grantId"])
  page -->|"code"| fn["handleRestoreUser"]
  fn -->|"requireAnon + rate limit"| mw["requireAnon · rateLimit"] -->|"runOp"| op["restoreUser"]
  op -->|"pre-check · allowance"| logs[("activities · bans · auth_attempts")]
  op -->|"verify · hash anchor code"| hash{{"AuthHasher DO"}}
  op -->|"restore · re-point · convert bans · create session · trust network · retire anon · close · re-arm anchor"| tx[("users_archive → users · trusted_sources · user_restore_grants · activities · bans · bans_archive · email_change_recoveries · email_change_recoveries_archive · sessions · anons · anons_archive")]
  op -->|"session + access returned"| cookie[/"handler always sets auth cookies"/]
  op -->|"re-armed anchor code"| mail{{"EmailService"}}
  op -->|"log"| logs
  page -->|"resend"| resendFn["handleResendRestoreCode"] -->|"rotate · send"| mail`

const authFlows: FeatureFlow[] = [
	{
		key: 'create-account',
		name: 'Create account',
		routes: ['/sign-up'],
		serverFunctions: ['handleEmailRequestPasscode', 'handleEmailVerifyPasscode'],
		ops: [
			'checkEmailRequestPasscodeAccess',
			'registerAnon',
			'emailRequestPasscode',
			'emailVerifyPasscode',
		],
		models: [
			'anons',
			'anons_archive',
			'auth_attempts',
			'email_verifications',
			'email_verifications_archive',
			'users',
			'sessions',
			'trusted_sources',
			'trusted_sources_archive',
			'activities',
			'activities_archive',
			'bans',
			'bans_archive',
		],
		charts: [
			{label: 'Request code', source: requestPasscodeChart('/sign-up')},
			{label: 'Verify code', source: verifyPasscodeChart('/sign-up')},
		],
		notes: [
			'Checks rate limits and bans before issuing or verifying a code.',
			'An unauthenticated request for an existing account whose network is a live trusted source skips only the credential ban; IP/Anon bans, resend limits, send weight, and attempt bounds still apply. Unknown emails and new sign-up accounts keep the strict block.',
			'A registered anon whose row is missing is replaced with a fresh identity and the request retried once.',
			'New emails create the account and session and record the request network as a trusted source. Local email lands in Mailpit.',
			'Failed sends best-effort archive the verification row: concurrent-rotation/missing-row races are swallowed; other failures are logged and an immediate retry can still hit the resend floor. Wrong codes consume the per-code attempt budget; exhausting it refuses further guesses until expiry or resend, leaving an in-flight correct check able to burn the row.',
			'A sign-up race against an existing email falls back to sign-in with the already-verified code.',
		],
		mailpit: true,
	},
	{
		key: 'sign-in',
		name: 'Sign in',
		routes: ['/sign-in'],
		serverFunctions: [
			'handlePasswordSignIn',
			'handleEmailRequestPasscode',
			'handleEmailVerifyPasscode',
		],
		ops: [
			'passwordSignIn',
			'checkEmailRequestPasscodeAccess',
			'registerAnon',
			'emailRequestPasscode',
			'emailVerifyPasscode',
		],
		models: [
			'users',
			'sessions',
			'anons',
			'anons_archive',
			'auth_attempts',
			'email_verifications',
			'email_verifications_archive',
			'trusted_sources',
			'trusted_sources_archive',
			'activities',
			'activities_archive',
			'bans',
			'bans_archive',
		],
		charts: [
			{label: 'Password', source: passwordSignInChart},
			{label: 'Request code', source: requestPasscodeChart('/sign-in')},
			{label: 'Verify code', source: verifyPasscodeChart('/sign-in')},
		],
		notes: [
			'Both branches set auth cookies and record the request network as a trusted source on credential-backed success. Passcode sign-in uses the same request and verify ops as sign-up.',
			'A registered anon whose row is missing is replaced with a fresh identity and the request retried once.',
			'Unknown emails and wrong passwords share one generic error.',
			'A passcode request for an unknown email sends a no-account notice instead of a code.',
			'When a credential ban is active, an existing account on a live trusted source may still request a passcode (IP/Anon bans, resend limits, and send weight still apply); unknown emails keep the strict block.',
			'When the stored password hash lags, passwordSignIn returns a passwordRehash handoff; handlePasswordSignIn schedules rehashPasswordInBackground (compare-and-swap on the verified hash) and continues to set cookies.',
		],
	},
	{
		key: 'verify-session',
		name: 'Verify session',
		routes: ['All server function calls'],
		serverFunctions: ['verifyAnon (middleware)', 'verifyAuth (middleware)'],
		ops: ['verifyAccess', 'refresh'],
		models: ['sessions', 'users', 'activities', 'bans'],
		charts: [
			{label: 'Access token', source: verifyAccessChart},
			{label: 'Refresh fallback', source: refreshChart},
		],
		notes: [
			'Valid access tokens are decrypted, paired with the refresh JWS by session id, and checked with no Postgres round trip.',
			'Refresh runs only when the access cookie is missing or invalid. The current generation rotates the session nonce and both token cookies, and records a short-lived grace token on the session for retries.',
			'A one-generation-old refresh token replays through the grace token, locking the session row by id, capturing one database evaluation time after that wait, and checking liveness against it under a row lock held through signing so a lock wait or concurrent sign-out/credential change cannot mint for a dead session. Older tokens revoke the session and notify the account owner.',
			'A future-generation refresh token is rejected without revoking the session.',
			'Refresh pre-checks only the IP network; USER scope is never enforced by auth, so a USER ban never refuses a refresh or falls through to Anon. An IP ban refusal still returns 429 with the cookies unchanged.',
			'An invalid access token falls through to refresh rather than clearing cookies; only a definitive refresh failure, or a valid access token paired with an unusable or differently paired refresh token (both cookies present), clears both cookies and continues as an Anon.',
			'Direct op control failures — a ban refusal or allowance denial — surface as a direct 429, and rollback-safe conflicts still failing after bounded retries surface as a direct 503; both keep the cookies unchanged. verifyAuth and verifyAnon rethrow KnownServerError before any token fallback. Infrastructure failures during initial verification or fresh Anon signing surface as a 503 with the cookies unchanged; a failed best-effort Anon renewal keeps the current verified token.',
		],
	},
	{
		key: 'sign-out',
		name: 'Sign out',
		routes: ['/settings', 'User menu'],
		serverFunctions: ['handleSignOut', 'handleSignOutAll'],
		ops: ['signOut', 'signOutAll'],
		models: [
			'sessions',
			'sessions_archive',
			'users',
			'email_verifications',
			'email_verifications_archive',
			'activities',
			'bans',
		],
		charts: [{source: signOutChart}],
		notes: [
			'Archives sessions, clears auth cookies, and issues a fresh Anon on success.',
			'Single sign-out verifies the refresh token. Sign out all verifies that the refresh session is still live, belongs to the authenticated User, and its nonce matches, then bumps the User’s auth generation, archives every Session, and retires every outstanding email passcode for the User and email; a dead session surfaces an error instead of a local sign-out.',
		],
	},
	{
		key: 'change-password',
		name: 'Change password',
		routes: ['/settings'],
		serverFunctions: [
			'handlePasswordReverify',
			'handlePasswordChange',
			'handleEmailRequestPasscodeFromSession',
			'handleEmailReverify',
		],
		ops: ['passwordReverify', 'passwordChange', 'emailRequestPasscode', 'emailReverify'],
		models: [
			'users',
			'sessions',
			'sessions_archive',
			'email_verifications',
			'email_verifications_archive',
			'auth_attempts',
			'trusted_sources',
			'trusted_sources_archive',
			'activities',
			'bans',
		],
		charts: [{source: passwordChangeChart}],
		notes: [
			'Requires a fresh sudo verification. Password change updates the hash, bumps the User’s auth generation, and retires every outstanding email passcode. With the Sign out of other sessions option on it archives other sessions and reissues this device by default; unchecking the option keeps them. Settings shows the option for every password set or change; the welcome setup drawer omits it and sends false, leaving other sessions live. Sends a confirmation email.',
			'Password and email reverify charge the signed-in account attempt allowance before hashing and record the request network as a trusted source on success; auth pre-checks ignore USER scope, so a USER ban never blocks reverify or account changes.',
			'Stale sudo fails before any update; new passwords are strength-checked in the handler.',
		],
	},
	{
		key: 'change-email',
		name: 'Change email',
		routes: ['/settings'],
		serverFunctions: ['handleEmailRequestPasscodeForEmailChange', 'handleEmailChange'],
		ops: ['emailRequestPasscode', 'emailChange'],
		models: [
			'users',
			'sessions',
			'sessions_archive',
			'email_verifications',
			'email_verifications_archive',
			'email_change_recoveries',
			'email_change_recoveries_archive',
			'auth_attempts',
			'activities',
			'activities_archive',
			'bans',
			'bans_archive',
		],
		charts: [{label: 'Change email', source: emailChangeChart}],
		notes: [
			'Settings → Profile requires sudo for the request and confirms sudo, live session, and the IP ban pre-check at confirm. The passcode request charges the account allowance before sending; an email-change target owned by another account gets an already-in-use notice instead of a passcode while the response stays generic. The confirm verifies through email-change passcode rules.',
			'The first forward change arms a recovery anchor at the previous address and sends it a recovery code; a later change keeps the anchor, changing back clears it, and an expired anchor is archived and replaced. The previous non-anchor address gets a confirmation, never a usable code.',
			'With Sign out of other sessions on, other sessions are archived and this device is reissued; off keeps them. The change bumps auth generation and retires outstanding passcodes; confirmation and anchor mail are best-effort after commit.',
		],
		mailpit: true,
	},
	{
		key: 'recover-email',
		name: 'Recover a changed email',
		routes: ['/recover-email'],
		serverFunctions: ['handleRecoverEmailChange', 'handleResendEmailChangeRecovery'],
		ops: ['recoverEmailChange', 'resendEmailChangeRecovery'],
		models: [
			'email_change_recoveries',
			'email_change_recoveries_archive',
			'users',
			'sessions',
			'sessions_archive',
			'email_verifications',
			'email_verifications_archive',
			'auth_attempts',
			'activities',
			'activities_archive',
			'bans',
			'bans_archive',
		],
		charts: [{source: recoverEmailChart}],
		notes: [
			'The page is signed out only. A wrong code gets the same generic error as a missing, expired, or ambiguous anchor, and the anchor is never retired by guesses.',
			'A successful revert restores the anchor address, clears any password, bumps the auth generation, archives every Session, and archives the anchor. It never arms another code; only the removed address gets a notice.',
			`Resend rotates the code and restarts its code clock (${RECOVERY_CODE_EXPIRATION}, capped at the window deadline); the recovery window stays ${RECOVERY_WINDOW} from the first change. More than one active anchor for the address sends nothing.`,
			'If another account holds the anchor address when a correct code arrives, the revert fails closed. Support verifies the account owner and restores the address manually.',
		],
		mailpit: true,
	},
	{
		key: 'remove-account',
		name: 'Remove account',
		routes: ['/settings'],
		serverFunctions: ['handleRemoveUser'],
		ops: ['removeUser'],
		models: [
			'users',
			'users_archive',
			'sessions',
			'sessions_archive',
			'email_verifications',
			'email_verifications_archive',
			'email_change_recoveries',
			'email_change_recoveries_archive',
			'trusted_sources',
			'trusted_sources_archive',
			'activities',
			'activities_archive',
			'bans',
			'bans_archive',
			'anons_archive',
			'user_restore_grants',
		],
		charts: [{source: removeAccountChart}],
		notes: [
			'Requires sudo. The transaction archives the User and runs the users cascade — archiving sessions, user-keyed email verifications, the recovery anchor, and the account’s trusted sources, re-pointing activities, bans, and archived anon rows to the user archive — retires passcodes for the removed current address (user- and anon-keyed rows; not the recovery anchor address), then writes the restore grants as its final conditional write: the current address always for the full restore window from removal, and the removal-archived anchor only while its original window is still live at that write, preserving that deadline.',
			'Codes are hashed before the transaction. Notices are best-effort after commit; a send failure never fails the removal.',
			'The op issues a fresh Anon token; the handler clears auth cookies and sets the anon cookie. A concurrent removal is a no-op success.',
		],
		mailpit: true,
	},
	{
		key: 'reactivate-account',
		name: 'Reactivate user',
		routes: ['/reactivate-account/$grantId'],
		serverFunctions: ['handleRestoreUser', 'handleResendRestoreCode'],
		ops: ['restoreUser', 'resendRestoreCode'],
		models: [
			'user_restore_grants',
			'users',
			'users_archive',
			'auth_attempts',
			'activities',
			'bans',
			'bans_archive',
			'email_change_recoveries',
			'email_change_recoveries_archive',
			'sessions',
			'sessions_archive',
			'trusted_sources',
			'trusted_sources_archive',
			'anons',
			'anons_archive',
		],
		charts: [{source: restoreUserChart}],
		notes: [
			'The page is signed out only and takes the grant id from the path and the code; the email is never shown or requested.',
			'Wrong codes charge IP, credential, and the registered Anon when present; never the User. A malformed grant UUID resolves to the client invalid-grant outcome, while an unknown server grant returns the 422 invalid-grant message; a closed grant or expired window is returned as a normal outcome (`already_restored`, `grant_expired`) instead of a 422 failure.',
			'Reactivation creates the session, retires the Anon, and records the restoring network as the account’s first trusted source inside the restore transaction; a session failure rolls the restore back, and the handler always sets auth cookies on success. USER bans are product-action restrictions and never withhold reactivation.',
			`Resend rotates the code and restarts its code clock (${RESTORE_CODE_EXPIRATION}, capped at the window deadline); the current-address grant keeps its ${RESTORE_WINDOW} deadline from removal while the anchor grant preserves the recovery anchor’s original deadline, and neither is extended by resend.`,
			'A CURRENT grant re-arms the removal-archived anchor as a final conditional write after the grant close, only while its window is still live when the anchor is written; the recovery code is sent after commit only when that live row is inserted. An ANCHOR grant returns the User to the old address and does not re-arm the anchor (it stays archived).',
		],
		mailpit: true,
	},
]

const references = [
	{
		label: 'OWASP ASVS',
		href: 'https://owasp.org/www-project-application-security-verification-standard/',
	},
	{
		label: 'OWASP password storage',
		href: 'https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html',
	},
	{
		label: 'OWASP session management',
		href: 'https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html',
	},
	{label: 'RFC 9106: Argon2', href: 'https://www.rfc-editor.org/rfc/rfc9106'},
]

/** The email-change anchor and signed-out revert, split out to keep the panel component readable. */
function EmailChangeRecoverySection() {
	return (
		<PanelSection id="auth-email-recovery" title="Email-change recovery">
			<Prose>
				Changing the account email is the one identity change a password cannot undo. The first
				forward change therefore arms a recovery anchor: the address the account had before the
				change, held for {RECOVERY_WINDOW}. A signed-out code to that address restores it.
			</Prose>
			<PanelList>
				<PanelRow label="anchor">
					One active row per User in <InlineCode>email_change_recoveries</InlineCode> (
					<InlineCode>email_change_recoveries_archive</InlineCode> keeps the record). A later
					forward change while the anchor is live keeps it and never extends its window; changing
					back to the anchor clears it without arming a code. An expired anchor is archived by the
					next forward change regardless of the new address (freeing the one-per-User slot);
					recovery and resend ignore it.
				</PanelRow>
				<PanelRow label="code">
					A {RECOVERY_CODE_LENGTH}-digit numeric recovery code (
					<InlineCode>RecoveryCode</InlineCode> in{' '}
					<InlineCode>src/isomorphic/validators.ts</InlineCode>), valid for{' '}
					{RECOVERY_CODE_EXPIRATION} and capped at the anchor window deadline, single use, Argon2id
					hashed. It is sent only to the anchor. No recovery code is ever sent to the address a
					change added.
				</PanelRow>
				<PanelRow label="revert">
					The signed-out page takes the anchor address and code. Success restores the address,
					clears any password, bumps <InlineCode>authGeneration</InlineCode>, archives every
					Session, and archives the anchor in one transaction. It never arms another code; only the
					removed address gets a notice.
				</PanelRow>
				<PanelRow label="resend">
					Resend rotates the code and restarts its code clock (capped by {RECOVERY_CODE_EXPIRATION}
					and the window deadline), at most once every {RECOVERY_RESEND_FLOOR}, without extending
					the window. The response body is identical whether or not an anchor exists; more than one
					active anchor for the address sends nothing. Only an anchor awaits delivery, so response
					timing can still differ; that residual is accepted.
				</PanelRow>
				<PanelRow label="limits">
					Wrong codes reserve an attempt and are audited, but never retire the anchor. The auth
					attempt allowance per network and anchor address — with no trusted-source escape — plus
					failure-weighted bans are the durable bound. The recovery page returns one generic failure
					for every sensitive branch.
				</PanelRow>
				<PanelRow label="expiry">
					The {RECOVERY_WINDOW} window is absolute from the first change. An expired anchor is
					unusable; recovery and resend ignore it, and the next forward change archives it
					regardless of address so a new anchor can arm for the then-current address. The daily
					retention sweep erases its stored address after {RECOVERY_ANCHOR_RETENTION_WINDOW} past
					expiry, keeping the audit row. Support handles the tail.
				</PanelRow>
				<PanelRow label="taken address">
					If the anchor address is held by another account when a correct code arrives, the revert
					fails closed with the same generic message. Support verifies the account owner and
					restores the address manually; do not weaken the unique index.
				</PanelRow>
				<PanelRow label="released address">
					Control of the pre-change address is the proof for the window. If that address changes
					hands before the window ends, its new holder can request a code and revert the account;
					the window bounds this accepted risk. The removal <InlineCode>ANCHOR</InlineCode> grant
					inherits it.
				</PanelRow>
				<PanelRow label="ambiguous address">
					If more than one active anchor shares the address, recovery and resend send nothing
					instead of guessing which account a code belongs to. Support resolves the account by other
					means.
				</PanelRow>
			</PanelList>
		</PanelSection>
	)
}

/** Account removal and the signed-out reactivation path, split out like the email-change section. */
function RemovalRecoverySection() {
	return (
		<PanelSection id="auth-removal-recovery" title="Removal recovery">
			<Prose>
				Removal is immediate: the same transaction archives the User and inserts a restore grant for
				the current address, plus one for the recovery anchor when it was live. The current-address
				grant expires {RESTORE_WINDOW} from removal; the anchor grant preserves the recovery
				anchor’s original window deadline, so removal never extends it. Resending a code never
				extends either deadline.
			</Prose>
			<PanelList>
				<PanelRow label="grants">
					The current address always gets a grant; the recovery anchor gets one only when it was
					live at removal. Each row owns its own UUID, code, send floor, and stored deadline; the
					UUID is the page handle, so the reactivation page never asks for or displays an email.
					There is no archive twin: a grant is an expiring capability, swept by{' '}
					<InlineCode>purgeRestoreGrants</InlineCode> in batches once its window is past the
					retention period; the permanent record is the user archive row plus the removal activity.
					The daily schedule lives in <PanelLink panel="runtime">Runtime & hashing</PanelLink>. The
					anchor grant carries the recovery anchor’s released-address accepted risk.
				</PanelRow>
				<PanelRow label="code">
					{RESTORE_CODE_LENGTH} digits, with {RESTORE_CODE_EXPIRATION} expiry and also bounded by
					the stored window deadline (resend caps stored code expiry at that deadline), Argon2id
					hashed, and single-use. There is no attempt counter: the auth attempt allowance bounds
					hashing and every guess is an activity. Resend rotates after {RESTORE_RESEND_FLOOR},
					charges the allowance, carries weight 0, caps the code expiry at the window deadline, and
					never extends the window. On an allowed request the response body is identical for known
					and unknown grants; a resolved grant additionally pre-checks the grant email and charges
					the credential allowance, so a credential-target denial can return 429 only for a resolved
					grant. Only a live grant awaits delivery, an accepted residual timing difference.
				</PanelRow>
				<PanelRow label="reactivate">
					The signed-out page takes the grant id and the code. A successful transaction locks the
					grant group, re-inserts the User with the archived id and creation time, the grant email,
					no password, and the archived <InlineCode>authGeneration</InlineCode> plus one; re-points
					activities (activity targets re-point while canonical{' '}
					<InlineCode>activity_ban_scopes</InlineCode> rows stay with the activity) through the
					users restore cascade (there is no opt-in registry); creates the session, retires the
					Anon, and records the restoring network as the account’s first trusted source; then locks
					the removed-user ban rows in id order and captures one shared final database evaluation
					time. That same time merges/archives restored bans: two active{' '}
					<InlineCode>ARCHIVED_USER</InlineCode>/<InlineCode>USER</InlineCode> bans merge and
					archive the merged-away row, while an expired sibling drops without weight or evidence,
					and a live converted <InlineCode>ARCHIVED_USER</InlineCode> takes{' '}
					<InlineCode>USER</InlineCode>. The access token is minted with the sudo lease, every grant
					in the group closes only if the verified target grant’s window and code are live at that
					time, and, with the same time, a CURRENT restore re-arms the removal-archived anchor only
					if the anchor window is still live, so an expired anchor is never inserted and its notice
					is suppressed. The group lock serializes CURRENT and ANCHOR grants. A taken address or an
					expiry crossed during a wait rolls the whole transaction back, with an expired window
					returned as the expiry outcome.
				</PanelRow>
				<PanelRow label="session">
					Inside the same restore transaction, the reactivation creates the session, retires the
					Anon, and records the restoring network as the account’s first trusted source; a session
					failure rolls the restore back. The handler always sets the auth cookies on success, and
					the client clears its identity cache before redirecting. Only the anchor recovery-code
					email is sent after commit. A <InlineCode>USER</InlineCode> ban is a product-action
					restriction and never withholds the session.
				</PanelRow>
				<PanelRow label="limits">
					Pre-check bans for the client IP, the Anon, and the grant email (excluding{' '}
					<InlineCode>USER</InlineCode>), then charge the auth attempt allowance for the credential
					and network targets with no trusted-source escape; an unknown grant charges the network
					allowance only. A wrong code charges IP, credential, and the registered Anon when present;
					never the User. A successful resend logs at weight 0. The targets, allowances, and ban
					rules live in <PanelLink panel="abuse">Rate limits & bans</PanelLink>.
				</PanelRow>
			</PanelList>
		</PanelSection>
	)
}

/** Sessions, token pair, and auth-generation policy, split out to keep AuthPanel readable. */
function SessionsAndTokensSection() {
	return (
		<PanelSection id="auth-sessions" title="Sessions and tokens">
			<PanelList>
				<PanelRow label="access">
					JWE, {accessTokenMinutes} minutes (
					<InlineCode>ACCESS_TOKEN_EXPIRATION_MILLISECONDS</InlineCode> in{' '}
					<InlineCode>src/db/ops/auth/tokens/consts.ts</InlineCode>). Carries{' '}
					<InlineCode>userId</InlineCode>, its <InlineCode>sessionId</InlineCode>, and the optional
					sudo expiry. It is verified by decryption with no Postgres round trip, then paired with
					the refresh JWS.
				</PanelRow>
				<PanelRow label="refresh">
					JWS, tied to the Session lifetime: the sliding <InlineCode>expiresAt</InlineCode> clamped
					to the absolute cap (<InlineCode>SESSION_ABSOLUTE_EXPIRATION_DAYS</InlineCode> in{' '}
					<InlineCode>src/db/models/sessions/consts.ts</InlineCode>). The cap is derived from the
					session’s <InlineCode>createdAt</InlineCode>, not stored as a column. The session stores
					the nonce hash, not the nonce; the encrypted grace slot is stored separately. Each
					current-generation refresh rotates the nonce, the generation, and both cookies.
				</PanelRow>
				<PanelRow label="refresh grace">
					A {REFRESH_GRACE_SECONDS}-second encrypted successor nonce (
					<InlineCode>graceExpiresAt</InlineCode>, from{' '}
					<InlineCode>REFRESH_GRACE_SECONDS</InlineCode> in{' '}
					<InlineCode>src/db/models/sessions/consts.ts</InlineCode>). A token one generation behind
					replays through it; anything older revokes the session and notifies the owner. A future
					generation is rejected without revoking.
				</PanelRow>
				<PanelRow label="auth generation">
					Each User carries a monotonic generation that password change, email change, email-change
					recovery revert, and sign-out-all bump. Session creation locks the User row and re-checks
					the generation the caller observed, so a verified sign-in cannot insert a session after
					those ops commit. Reverify runs the same check before minting sudo. Password change and
					email change also sign out other sessions and reissue the current device by default;
					unchecking the option leaves sessions live.
				</PanelRow>
				<PanelRow label="cookies">
					<InlineCode>access</InlineCode>, <InlineCode>refresh</InlineCode>, and{' '}
					<InlineCode>anon</InlineCode> are httpOnly, SameSite=Lax, path <InlineCode>/</InlineCode>,
					and secure in production. Production defaults to <InlineCode>__Host-Http-</InlineCode>{' '}
					with no <InlineCode>Domain</InlineCode> (host-only; a production build rejects{' '}
					<InlineCode>VITE_COOKIE_DOMAIN</InlineCode> until the access JWE binds the session); dev
					uses plain names plus the branch suffix. Issuing auth cookies deletes the Anon cookie.
				</PanelRow>
				<PanelRow label="rollout">
					Changing a token type’s derivation invalidates every token of that type minted before the
					deploy. The README deployment checklist owns the rotation steps;{' '}
					<PanelLink panel="abuse">Rate limits & bans</PanelLink> owns the failure weights.
				</PanelRow>
			</PanelList>
			<Prose>
				A definitive invalid refresh token clears both auth cookies and continues as an Anon. Op
				control failures such as a ban refusal or auth attempt allowance denial surface as a direct
				429 with the cookies unchanged; rollback-safe conflicts that exhaust their bounded retries
				surface as a direct 503 with the shared service-unavailable message. An infrastructure
				failure during initial verification or fresh Anon signing is rejected with 503 before the
				handler; a failed best-effort Anon renewal keeps the verified token. Middleware & identity
				owns that decision table. Per-token failure weights live in{' '}
				<PanelLink panel="abuse">Rate limits & bans</PanelLink>; the table owns the states and
				weights.
			</Prose>
		</PanelSection>
	)
}

/** Topic docs for accounts, sessions, and the identity they produce. */
export function AuthPanel() {
	return (
		<>
			<PanelHeader
				title="Auth"
				description="Accounts, sessions, and the identity checked on every request."
			/>

			<PanelSection id="auth-identity" title="Identity model">
				<Prose>
					A request is always one of two things: a User with a session, or an Anon with an anonymous
					identity. The identity middleware resolves one before any server function or route guard
					runs.
				</Prose>
				<PanelList>
					<PanelRow label="User">
						An account with an email and an optional password. A User is created only after a
						passcode sent to that email is verified.
					</PanelRow>
					<PanelRow label="Session">
						One sign-in. The row stores the refresh generation, device metadata, and a{' '}
						{SESSION_EXPIRATION_DAYS}-day sliding expiry (the <InlineCode>expiresAt</InlineCode>{' '}
						default in <InlineCode>src/db/models/sessions/schemas.ts</InlineCode>).{' '}
						{absoluteSessionCap}{' '}
						{SESSION_ABSOLUTE_EXPIRATION_DAYS === null ? null : (
							<>
								Set <InlineCode>SESSION_ABSOLUTE_EXPIRATION_DAYS</InlineCode> to{' '}
								<InlineCode>null</InlineCode> to disable it.{' '}
							</>
						)}
						Revoking the session ends that sign-in.
					</PanelRow>
					<PanelRow label="Trusted source">
						An account-level row in <InlineCode>trusted_sources</InlineCode> for a network proven by
						a credential-backed success: password sign-in, passcode sign-in/sign-up, restore, or
						password/passcode reverify. Automatic refresh, failures, and sign-out never record
						trust; sign-out, session expiry, and credential changes keep it, while removal archives
						it with the User. Each proof slides <InlineCode>expiresAt</InlineCode> by{' '}
						{TRUSTED_SOURCE_WINDOW} (<InlineCode>TRUSTED_SOURCE_WINDOW</InlineCode>) and recording
						archives expired and over-cap rows ({TRUSTED_SOURCE_MAX_PER_USER} active per User;{' '}
						<InlineCode>src/db/models/trusted-sources/consts.ts</InlineCode>).{' '}
						<InlineCode>selectUserWithTrustedSourceByEmail</InlineCode> answers the trusted-source
						lookup; session <InlineCode>ipAddresses</InlineCode> remain display/audit history only.
					</PanelRow>
					<PanelRow label="Anon">
						A signed {ANON_COOKIE_WEEKS}-week JWS cookie (<InlineCode>ANON_COOKIE_WEEKS</InlineCode>{' '}
						in <InlineCode>src/db/ops/auth/anons/consts.ts</InlineCode>, applied by{' '}
						<InlineCode>setAnonCookie</InlineCode> in{' '}
						<InlineCode>src/middleware/_set-anon-cookie.ts</InlineCode>). The JWS carries the same
						expiry, and an active Anon is re-signed after a renewal interval so the window slides
						with visits. It stays stateless until the first passcode request creates an{' '}
						<InlineCode>anons</InlineCode> row.
					</PanelRow>
				</PanelList>
				<Prose>
					At sign-up the Anon row archives with the new <InlineCode>userId</InlineCode>, and its
					activities and bans re-point to the archive. Say Anon, never guest.
				</Prose>
				<Prose>
					See <PanelLink panel="middleware">Middleware & identity</PanelLink> for token resolution
					and outage handling, and <PanelLink panel="route-guards">Route guards</PanelLink> for
					which route group a page belongs in. Credential requests also pass through the limits and
					bans in <PanelLink panel="abuse">Rate limits & bans</PanelLink>.
				</Prose>
			</PanelSection>

			<PanelSection id="auth-email-verification" title="Email verification">
				<Prose>
					A six-digit passcode (<InlineCode>Passcode</InlineCode> in{' '}
					<InlineCode>src/isomorphic/validators.ts</InlineCode>) authorizes account creation.
					Verify-before-create means every User is verified by construction: no User row exists
					until a code sent to the address is accepted.
				</Prose>
				<PanelList>
					<PanelRow label="lifetime">
						{PASSCODE_EXPIRATION} (the <InlineCode>expiresAt</InlineCode> default in{' '}
						<InlineCode>src/db/models/email-verifications/schemas.ts</InlineCode>), kept within the
						OWASP ASVS out-of-band code lifetime ceiling. A new request replaces the active row for
						that email and identity; see <PanelLink panel="email">Email</PanelLink> for the resend
						gate.
					</PanelRow>
					<PanelRow label="attempts">
						{PASSCODE_MAX_ATTEMPTS_PER_CODE} wrong codes exhaust the row (
						<InlineCode>PASSCODE_MAX_ATTEMPTS_PER_CODE</InlineCode> in{' '}
						<InlineCode>src/db/ops/auth/strategies/email/consts.ts</InlineCode>). It stays active;
						further guesses fail until expiry/resend and rotation restarts the counter.
					</PanelRow>
					<PanelRow label="storage">
						Only the Argon2id hash is stored. A send failure best-effort archives the row (guarded
						by the passcode hash, so a concurrent rotation survives):
						concurrent-rotation/missing-row races are swallowed; other failures are logged and an
						immediate retry can still hit the resend floor.
					</PanelRow>
					<PanelRow label="cross-flow">
						One active row exists per email and identity. Sign-up and sign-in share the Anon’s code;
						reverify uses the User’s row. Anon-keyed codes verify only in the browser that requested
						them; User-keyed codes work from any signed-in device. A code stays valid until it is
						burned, expires, or is retired by sign-out-all, password change, email change,
						email-change recovery, or account removal (for the removed address).
					</PanelRow>
					<PanelRow label="delivery">
						Development sends to Mailpit. Production uses the configured email transport.
					</PanelRow>
					<PanelRow label="signed-in limits">
						Password/email reverify, email change, and signed-in passcode requests charge the
						account auth attempt allowance before hashing or sending instead of a USER ban;
						signed-in issuance locks the User row and re-asserts generation before writing, while
						the unauthenticated path can still mint for an old email after change/recovery (accepted
						residual). Auth logging excludes USER scope, so failures weigh only on
						IP/Anon/credential scopes. Details in{' '}
						<PanelLink panel="abuse">Rate limits & bans</PanelLink>.
					</PanelRow>
				</PanelList>
			</PanelSection>

			<EmailChangeRecoverySection />

			<RemovalRecoverySection />

			<PanelSection id="auth-flows" title="Flows">
				<Prose>
					Each flow is a real request path. Expand one for the route, server functions, ops, and
					models it touches.
				</Prose>
				<FeatureFlows flows={authFlows} idPrefix="auth" />
			</PanelSection>

			<SessionsAndTokensSection />

			<PanelSection id="auth-sudo" title="Sudo">
				<Prose>
					Sudo is a {sudoMinutes}-minute lease (<InlineCode>SUDO_EXPIRATION_WINDOW</InlineCode> in{' '}
					<InlineCode>src/db/ops/auth/consts.ts</InlineCode>) minted into the access token by
					session-creating sign-in paths or after a fresh password/email check. Email change,
					password change, and account removal require it; a stale lease fails before any write with
					a reverify message.
				</Prose>
				<Prose>
					Every session-creating sign-in path mints the lease — password sign-in, passcode sign-in,
					sign-up, restore, and password/email-change reissue — and reverify mints a fresh lease
					after password or emailed-code verification. Prompting for the same proof seconds later is
					friction without stopping anyone who already knows it. Requiring an emailed code for every
					sudo action would break password-only recovery for people who lost their old inbox, so
					that step is deferred until a lost-email recovery flow exists.
				</Prose>
				<Prose>
					<InlineCode>useHasSudo()</InlineCode> reads the lease in the client. Settings components
					gate destructive actions on it and open the reverify drawer when it is missing or expired.
					The read-only email lookup is sudo-gated but skips the live-session check, so Settings
					does not pay a session lookup on every render.
				</Prose>
			</PanelSection>

			<PanelSection id="auth-removal" title="Sign-out and removal">
				<PanelList>
					<PanelRow label="sign out">
						Verifies the refresh token, archives that Session, clears both auth cookies, and issues
						a fresh Anon. If the session is already invalid, revoked, or expired, it clears the
						cookies without an Anon; the next request issues one.
					</PanelRow>
					<PanelRow label="sign out all">
						Verifies the refresh token, requires its Session to still be live in the database and to
						belong to the authenticated User, and checks the refresh nonce (current or grace
						generation); then bumps the User’s <InlineCode>authGeneration</InlineCode>, archives
						every Session, retires outstanding email passcodes for the User and email, clears the
						cookies, and issues a new Anon. Unlike single sign-out, a dead session surfaces an error
						and keeps the cookie pair. A failed nonce check keeps that strict error at weight 0: it
						cannot archive anything, and the stale state must not ban the account’s recovery path.
					</PanelRow>
					<PanelRow label="stale session">
						The settings session list covers every live Session for the User, so a result without
						the current Session means this device has no live Session — missing, revoked, expired,
						foreign, or unreadable — and the handler clears both auth cookies and returns an empty
						list; the page then refreshes the router and the guard redirects to sign-in. It is a
						POST with a logout side effect — never load or prefetch it from a route loader or a
						query prefetch. Auth transitions also clear the client cache (
						<InlineCode>clearIdentityCache</InlineCode>) and notify other open tabs, so another tab
						does not keep the previous user’s sessions, profile, or sudo-gated email. Any protected
						action that already ran its live-session check clears the same cookies when it fails,
						without an extra read; <InlineCode>useDeadSessionRecovery</InlineCode> then clears the
						identity cache and refreshes the router, so the page does not keep rendering the dead
						identity. The reverify check blocks an evicted device from minting a replacement token,
						so the access token cannot outlive its Session by more than the remaining access-token
						lifetime.
					</PanelRow>
					<PanelRow label="liveness check">
						Session liveness is one prepared primary-key lookup per guarded action, never per render
						or per row; locked checks lock the session row by id first, capture a database
						evaluation time after that wait, and evaluate liveness against it. Once locked live,
						later waits on other rows do not re-run expiry or absolute-cap checks; a concurrent
						sign-out or revocation still waits on the Session row lock. The production Hyperdrive
						config must be cache-disabled: writes do not invalidate cached reads, so caching cannot
						be left to its default. Liveness queries use evaluation-time predicates and are
						uncacheable by accident; never rely on that for freshness.
					</PanelRow>
					<PanelRow label="remove account">
						Requires sudo. Archives the User; the users cascade archives sessions, user-keyed email
						verifications, and the recovery anchor, archives the account’s trusted sources,
						re-points activities and bans including archive twins, and re-points archived anon rows
						to the user archive. The same transaction retires remaining passcodes for the removed
						current address (including anon-keyed rows, not the recovery anchor address) and writes
						the restore grants as its final conditional write: the current address always, and the
						removal-archived anchor only while its window is still live at that write. The op issues
						a fresh Anon token; the handler clears auth cookies and sets the anon cookie.
					</PanelRow>
					<PanelRow label="repeat removal">
						A concurrent removal is treated as success; the desired end state is already true.
					</PanelRow>
				</PanelList>
			</PanelSection>

			<PanelSection id="auth-notes" title="Design notes">
				<PanelList>
					<PanelRow label="tokens">
						Self-rolled JWE/JWS plus database Sessions instead of an auth provider, so revocation
						and ban checks run inline. Access tokens are stateless until expiry; refresh rotation is
						the revocation point.
					</PanelRow>
					<PanelRow label="verify first">
						No User row and no password exists before inbox proof; the pending address lives in{' '}
						<InlineCode>email_verifications</InlineCode> with an Argon2id passcode hash until
						verified or retired.
					</PanelRow>
					<PanelRow label="revocation">
						All-or-own only. There is no per-session revoke, because a stolen cookie could otherwise
						run a watcher loop against every new Session the owner creates.
					</PanelRow>
					<PanelRow label="at rest">
						Passwords, passcodes, and recovery/restore codes are Argon2id hashes; refresh nonces are
						SHA-256 hashes; the grace nonce is encrypted under a separate secret ring. Each token
						purpose derives a separate key, so one derived key cannot stand in for another.
					</PanelRow>
					<PanelRow label="hashing">
						Password, passcode, and recovery/restore code hashing runs in AuthHasher.{' '}
						<PanelLink panel="runtime">Runtime & hashing</PanelLink> owns the shard keys and durable
						bounds.
					</PanelRow>
					<PanelRow label="secrets">
						Purpose tags do not protect a shared master secret. Production needs a distinct
						versioned JSON token secret ring per token purpose, per environment, and per database;{' '}
						<InlineCode>current</InlineCode> signs, <InlineCode>previous</InlineCode> verifies, and
						keys never expire. Key ids are unique across a ring and capped at{' '}
						<InlineCode>MAX_TOKEN_KEY_ID_BYTES</InlineCode> serialized JWT{' '}
						<InlineCode>kid</InlineCode> header bytes because the header travels in every cookie.
					</PanelRow>
					<PanelRow label="passcode limits">
						No cross-identity per-email cooldown — an attacker could exhaust it and lock the owner
						out. The per-network limits, send ceiling, and ban scopes — including the accepted
						shared-NAT cost — live in <PanelLink panel="abuse">Rate limits & bans</PanelLink>.
					</PanelRow>
				</PanelList>
			</PanelSection>

			<PanelReferences links={references} />
		</>
	)
}
