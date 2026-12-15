import {AUTH_ATTEMPT_ALLOWANCE, AUTH_ATTEMPT_WINDOW} from '#/db/models/auth-attempts/consts.ts'
import {
	RECOVERY_CODE_EXPIRATION,
	RECOVERY_RESEND_FLOOR,
	RECOVERY_WINDOW,
} from '#/db/models/email-change-recoveries/consts.ts'
import {PASSCODE_EXPIRATION} from '#/db/models/email-verifications/consts.ts'
import {
	SESSION_ABSOLUTE_EXPIRATION_DAYS,
	SESSION_EXPIRATION_DAYS,
} from '#/db/models/sessions/consts.ts'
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
import {REFRESH_GRACE_SECONDS} from '#/db/ops/auth/sessions/consts.ts'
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
  fn -->|"middleware"| rl["rateLimit · requireAnon"] -->|"runOp"| op["emailRequestPasscode"]
  fn -->|"runOp · if unregistered"| reg["registerAnon"] -->|"insert"| anons[("anons")]
  reg -->|"log"| logs[("activities · bans")]
  reg -.->|"registered anon · Set-Cookie"| cookie[/"anon cookie"/]
  op -->|"pre-check"| logs
  op -->|"anon liveness"| anons
  op -->|"lookup recipient"| users[("users")]
  op -->|"upsert code"| verifications[("email_verifications")]
  op -->|"hash code"| hash{{"AuthHasher DO"}}
  op -->|"send"| mail{{"EmailService"}}
  op -->|"send fails"| failedArchive[("email_verifications_archive")]
  op -->|"log"| logs`

const verifyPasscodeChart = (formPath: string) => `flowchart LR
  form(["${formPath}"]) -->|"email + passcode"| fn["handleEmailVerifyPasscode"]
  fn -->|"rate limit + requireAnonRegistered"| mw["rateLimit · requireAnonRegistered"] -->|"runOp"| op["emailVerifyPasscode"]
  op -->|"pre-check"| logs[("activities · bans")]
  op -->|"lookup / create"| account[("users · sessions")]
  op -->|"upsert row"| attempts[("auth_attempts")]
  op -->|"verify code"| verifications[("email_verifications")]
  op -->|"count attempt"| retry["count row attempt · archive at max attempts"]
  op -->|"verify hash"| hash{{"AuthHasher DO"}}
  op -->|"burn code"| archive[("email_verifications_archive")]
  op -->|"create session"| sessions[("sessions")]
  op -->|"retire anon"| anons[("anons · anons_archive")]
  op -->|"nonce hash"| hash
  op -->|"access JWE"| secrets{{"authLayer secrets"}}
  op -->|"notify existing"| mail{{"EmailService"}}
  op -->|"log"| logs
  fn -.->|"Set-Cookie: access + refresh · clear anon"| cookie[/"auth cookies"/]`

const passwordSignInChart = `flowchart LR
  form(["/sign-in"]) -->|"email + password"| fn["handlePasswordSignIn"]
  fn -->|"rate limit + requireAnon"| mw["rateLimit · requireAnon"] -->|"runOp"| op["passwordSignIn"]
  op -->|"pre-check"| logs[("activities · bans")]
  op -->|"lookup"| users[("users")]
  op -.->|"passwordRehash handoff"| rehash["rehashPasswordInBackground · CAS update hash"] --> users
  op -->|"upsert row"| attempts[("auth_attempts")]
  op -->|"verify password"| hash{{"AuthHasher DO"}}
  op -->|"nonce hash"| hash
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
  op -->|"userId · sessionId · sudoExpiresAt"| context["server fn context"]`

const refreshChart = `flowchart LR
  request(["HTTP request"]) -->|"invalid access"| verify["verifyAuth"]
  cookie[/"refresh cookie"/] -->|"JWS"| verify
  verify -->|"runOp"| op["refresh"]
  op -->|"load session"| sessions[("sessions")]
  op -->|"pre-check"| logs[("activities · bans")]
  op -->|"current generation"| rotate["verify nonce · CAS rotate"]
  rotate -->|"AuthHasher DO"| hash{{"AuthHasher DO"}}
  rotate -->|"new access + refresh"| nextCookie[/"access + refresh cookies"/]
  op -->|"one generation behind"| grace["grace replay"] -->|"new tokens"| nextCookie
  op -->|"older / expired grace"| revoke["revoke session"] -->|"notify"| mail{{"EmailService"}}
  op -->|"invalid / future"| clear["verifyAuth clears both cookies"]
  op -->|"log"| logs
  verify -->|"refresh ok"| context["server fn context"]`

const signOutChart = `flowchart LR
  menu(["/settings · user menu"]) -->|"this device"| outFn["handleSignOut"] --> authOut["signOutRateLimit · requireAuth"] -->|"runOp"| outOp["signOut"]
  outOp -->|"refresh JWS"| secrets{{"authLayer secrets"}}
  outOp -->|"verify nonce"| hash{{"AuthHasher DO"}}
  outOp -->|"read"| active[("sessions")]
  outOp -->|"archive"| sessions[("sessions_archive")]
  outOp -->|"log"| logs[("activities · bans")]
  outFn -.->|"refresh in · clear auth · set anon"| cookie[/"Set-Cookie"/]
  menu -->|"all devices"| allFn["handleSignOutAll"] --> authAll["signOutRateLimit · requireAuth"] -->|"runOp"| allOp["signOutAll"]
  allOp -->|"refresh JWS"| secrets
  allOp -->|"live session · nonce · grace"| active
  allOp -->|"verify nonce"| hash
  allOp -->|"archive by user"| sessions
  allOp -->|"log"| logs
  allFn -.->|"refresh in · clear auth · set anon"| cookie`

const passwordChangeChart = `flowchart LR
  form(["/settings"]) -->|"current password"| reverifyFn["handlePasswordReverify"]
  reverifyFn -->|"rate limit + requireAuth"| mw1["rateLimit · requireAuth"] -->|"runOp"| reverifyOp["passwordReverify"]
  reverifyOp -->|"pre-check"| logs[("activities · bans")]
  reverifyOp -->|"verify / rehash"| users[("users")]
  reverifyOp -->|"verify / rehash"| hash{{"AuthHasher DO"}}
  reverifyOp -->|"fresh sudo · access JWE"| access[/"access cookie"/]
  reverifyOp -->|"log"| logs
  form -->|"new password"| changeFn["handlePasswordChange · strength check"]
  changeFn -->|"rate limit + requireAuth"| mw2["rateLimit · requireAuth"] -->|"runOp"| changeOp["passwordChange"]
  changeOp -->|"pre-check"| logs
  changeOp -->|"live session"| sessionArchive[("sessions · sessions_archive")]
  changeOp -->|"sudo lease · stale fails"| sudo{"sudoExpiresAt"}
  changeOp -->|"update hash"| users
  changeOp -->|"hash new password"| hash
  changeOp -->|"existing password, sign-out-all on → archive other sessions"| sessionArchive
  changeOp -->|"same condition → reissue current session + access token"| access
  changeOp -->|"confirm"| mail{{"EmailService"}}
  changeOp -->|"log"| logs
  changeFn -.->|"existing password + sign-out-all on → reissued pair + fresh sudo"| access`

const recoverEmailChart = `flowchart LR
  page(["/recover-email"]) -->|"email + recovery code"| fn["handleRecoverEmailChange"]
  fn -->|"rate limit + requireAnon"| mw["rateLimit · requireAnon"] -->|"runOp"| op["recoverEmailChange"]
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
  resendFn -->|"rate limit + requireAnon"| resendMw["rateLimit · requireAnon"] -->|"runOp"| resendOp["resendEmailChangeRecovery"]
  resendOp -->|"rotate code"| anchors
  resendOp -->|"send code"| mail
  resendOp -->|"log"| logs`

const removeAccountChart = `flowchart LR
  settings(["/settings"]) -->|"remove"| fn["handleRemoveUser"]
  fn -->|"rate limit + requireAuth · sudo"| op["removeUser"]
  op -->|"archive"| archive[("users · users_archive")]
  op -->|"insert grants"| grants[("user_restore_grants")]
  op -->|"notify"| mail{{"EmailService"}}
  fn -.->|"clear auth · set anon"| cookie[/"anon cookie"/]`

const restoreUserChart = `flowchart LR
  notice(["removal notice"]) -->|"grant id + code"| page(["/reactivate-account/$grantId"])
  page -->|"code"| fn["handleRestoreUser"]
  fn -->|"rate limit + requireAnon"| mw["rateLimit · requireAnon"] -->|"runOp"| op["restoreUser"]
  op -->|"pre-check · allowance"| logs[("activities · bans · auth_attempts")]
  op -->|"verify"| hash{{"AuthHasher DO"}}
  op -->|"restore · re-point · convert bans · close"| tx[("users_archive → users · user_restore_grants · activities · bans · bans_archive")]
  op -->|"active USER ban"| banned["reactivated · no session"]
  op -->|"session · retire anon"| cookie[/"auth cookies"/]
  page -->|"resend"| resendFn["handleResendRestoreCode"] -->|"rotate · send"| mail{{"EmailService"}}`

const authFlows: FeatureFlow[] = [
	{
		key: 'create-account',
		name: 'Create account',
		routes: ['/sign-up'],
		serverFunctions: ['handleEmailRequestPasscode', 'handleEmailVerifyPasscode'],
		ops: ['registerAnon', 'emailRequestPasscode', 'emailVerifyPasscode'],
		models: [
			'anons',
			'anons_archive',
			'auth_attempts',
			'email_verifications',
			'email_verifications_archive',
			'users',
			'sessions',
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
			'A registered anon whose row is missing is replaced with a fresh identity and the request retried once.',
			'New emails create the account and session. Local email lands in Mailpit.',
			'Failed sends archive the verification row immediately. Wrong codes count up to the verifier’s attempt limit before the row is archived.',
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
		ops: ['passwordSignIn', 'registerAnon', 'emailRequestPasscode', 'emailVerifyPasscode'],
		models: [
			'users',
			'sessions',
			'anons',
			'anons_archive',
			'auth_attempts',
			'email_verifications',
			'email_verifications_archive',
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
			'Both branches set auth cookies. Passcode sign-in uses the same request and verify ops as sign-up.',
			'A registered anon whose row is missing is replaced with a fresh identity and the request retried once.',
			'Unknown emails and wrong passwords share one generic error.',
			'A passcode request for an unknown email sends a no-account notice instead of a code.',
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
			'A one-generation-old refresh token replays through the grace token. Older tokens revoke the session and notify the account owner.',
			'A future-generation refresh token is rejected without revoking the session.',
			'A valid access token with an unusable or differently paired refresh token clears both cookies immediately.',
			'Definitive token failures clear both cookies and continue as an Anon. Direct op control failures — a ban refusal or allowance denial — surface as a direct 429 with the cookies unchanged; verifyAuth and verifyAnon rethrow KnownServerError before any token fallback. Infrastructure failures surface as a 503 with the cookies unchanged.',
		],
	},
	{
		key: 'sign-out',
		name: 'Sign out',
		routes: ['/settings', 'User menu'],
		serverFunctions: ['handleSignOut', 'handleSignOutAll'],
		ops: ['signOut', 'signOutAll'],
		models: ['sessions', 'sessions_archive', 'activities', 'bans'],
		charts: [{source: signOutChart}],
		notes: [
			'Archives sessions, clears auth cookies, and issues a fresh Anon on success.',
			'Single sign-out verifies the refresh token. Sign out all verifies that the refresh session is still live and its nonce matches, then archives every Session; a dead session surfaces an error instead of a local sign-out.',
		],
	},
	{
		key: 'change-password',
		name: 'Change password',
		routes: ['/settings'],
		serverFunctions: ['handlePasswordReverify', 'handlePasswordChange'],
		ops: ['passwordReverify', 'passwordChange'],
		models: ['users', 'sessions', 'sessions_archive', 'activities', 'bans'],
		charts: [{source: passwordChangeChart}],
		notes: [
			'Requires a fresh sudo verification. Password change on an existing password signs out other sessions and reissues this device by default; unchecking the option keeps them, and a first-time set leaves sessions live. Sends a confirmation email.',
			'Stale sudo fails before any update; new passwords are strength-checked in the handler.',
		],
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
			'activities',
			'activities_archive',
			'bans',
			'bans_archive',
		],
		charts: [{source: recoverEmailChart}],
		notes: [
			'The page is signed out only. A wrong code gets the same generic error as a missing, expired, or ambiguous anchor, and the anchor is never retired by guesses.',
			'A successful revert restores the anchor address, clears any password, bumps the identity generation, archives every Session, and archives the anchor. It never arms another code; only the removed address gets a notice.',
			`Resend rotates the code and restarts its code clock (${RECOVERY_CODE_EXPIRATION}); the recovery window stays ${RECOVERY_WINDOW} from the first change. More than one active anchor for the address sends nothing.`,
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
			'activities',
			'bans',
			'bans_archive',
			'user_restore_grants',
		],
		charts: [{source: removeAccountChart}],
		notes: [
			'Requires sudo. The transaction archives the User and inserts the current restore grant plus the anchor grant when the anchor is live.',
			'Codes are hashed before the transaction. Notices are best-effort after commit; a send failure never fails the removal.',
			'The request leaves with a fresh Anon. A concurrent removal is a no-op success.',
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
			'activities',
			'bans',
			'bans_archive',
			'email_change_recoveries',
			'email_change_recoveries_archive',
			'sessions',
			'sessions_archive',
			'anons',
			'anons_archive',
		],
		charts: [{source: restoreUserChart}],
		notes: [
			'The page is signed out only and takes the grant id from the path and the code; the email is never shown or requested.',
			'Wrong codes charge IP and credential, never the User. Unknown grants get a generic failure; terminal states are link expired and already reactivated.',
			'An active USER-scope ban, including one earned while removed, reactivates the User but withholds the session. Otherwise the reactivation mints a session, retires the Anon, and sets the auth cookies.',
			`Resend rotates the code and restarts its code clock (${RESTORE_CODE_EXPIRATION}); the restore window stays ${RESTORE_WINDOW} from removal.`,
			'A CURRENT grant re-arms a live archived anchor and sends it a fresh code; an ANCHOR grant returns the User to the old address and clears the anchor.',
		],
		mailpit: true,
	},
]

const references = [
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
					forward change keeps the anchor and never extends its window; changing back to the anchor
					clears it without arming a code.
				</PanelRow>
				<PanelRow label="code">
					A numeric recovery code (<InlineCode>RecoveryCode</InlineCode> in{' '}
					<InlineCode>src/isomorphic/validators.ts</InlineCode>), valid {RECOVERY_CODE_EXPIRATION},
					single use, Argon2id hashed. It is sent only to the anchor. No recovery code is ever sent
					to the address a change added.
				</PanelRow>
				<PanelRow label="revert">
					The signed-out page takes the anchor address and code. Success restores the address,
					clears any password, bumps <InlineCode>sessionGeneration</InlineCode>, archives every
					Session, and archives the anchor in one transaction. It never arms another code; only the
					removed address gets a notice.
				</PanelRow>
				<PanelRow label="resend">
					Resend rotates the code and restarts its code clock ({RECOVERY_CODE_EXPIRATION}), at most
					once every {RECOVERY_RESEND_FLOOR}, without extending the window. The response is
					identical whether or not an anchor exists; more than one active anchor for the address
					sends nothing.
				</PanelRow>
				<PanelRow label="limits">
					Wrong codes reserve an attempt and are audited, but never retire the anchor. The auth
					attempt allowance per network and anchor address, plus failure-weighted bans, are the
					durable bound. The recovery page returns one generic failure for every sensitive branch.
				</PanelRow>
				<PanelRow label="expiry">
					The {RECOVERY_WINDOW} window is absolute from the first change. An expired anchor is
					unusable and is archived lazily by the next recovery, resend, or forward change that names
					its address; after expiry, support handles the tail.
				</PanelRow>
				<PanelRow label="taken address">
					If the anchor address is held by another account when a correct code arrives, the revert
					fails closed with the same generic message. Support verifies the account owner and
					restores the address manually; do not weaken the unique index.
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
				the current address, plus one for the recovery anchor when it was live. The stored window is
				{RESTORE_WINDOW} from removal; resending a code never extends it.
			</Prose>
			<PanelList>
				<PanelRow label="grants">
					The current address always gets a grant; the recovery anchor gets one only when it was
					live at removal. Each row owns its own UUID, code, send floor, and stored deadline; the
					UUID is the page handle, so the reactivation page never asks for or displays an email.
					There is no archive twin: a grant is an expiring capability, swept by{' '}
					<InlineCode>purgeRestoreGrants</InlineCode> in batches once its window is past the
					retention period; the permanent record is the user archive row plus the removal activity.
					The daily schedule lives in <PanelLink panel="runtime">Runtime & hashing</PanelLink>.
				</PanelRow>
				<PanelRow label="code">
					{RESTORE_CODE_LENGTH} digits, valid {RESTORE_CODE_EXPIRATION}, Argon2id hashed, and
					single-use. There is no attempt counter: the auth attempt allowance bounds hashing and
					every guess is an activity. Resend rotates after {RESTORE_RESEND_FLOOR}, charges the
					allowance, carries weight 0, and never extends the window.
				</PanelRow>
				<PanelRow label="reactivate">
					The signed-out page takes the grant id and the code. A successful transaction locks the
					grant group, re-inserts the User with the archived id and creation time, the grant email,
					no password, and generation 0; re-points activities and bans (
					<InlineCode>ARCHIVED_USER</InlineCode> bans convert to <InlineCode>USER</InlineCode>{' '}
					scope, merging into an existing pre-removal <InlineCode>USER</InlineCode> ban); restores
					any app models that opt in, keyed by <InlineCode>usersArchiveId</InlineCode>; re-arms the
					anchor only through CURRENT; then closes every grant in the group. The group lock
					serializes CURRENT and ANCHOR grants. A taken address rolls the whole transaction back.
				</PanelRow>
				<PanelRow label="session">
					After commit, <InlineCode>selectActiveByUser</InlineCode> checks only an active{' '}
					<InlineCode>USER</InlineCode>-scope ban (the restored bans were already merged into it);
					any match keeps the User reactivated but withholds the session. Otherwise the reactivation
					mints a new session and access token with the sudo lease, retires the Anon, and sets the
					auth cookies; the client clears its identity cache and redirects.
				</PanelRow>
				<PanelRow label="limits">
					Pre-check bans for the client IP, the Anon, and the grant email, then charge the auth
					attempt allowance ({AUTH_ATTEMPT_ALLOWANCE.credential} credential /{' '}
					{AUTH_ATTEMPT_ALLOWANCE.network} network per {AUTH_ATTEMPT_WINDOW}) with no known-network
					escape; an unknown grant charges the network allowance only. A wrong code charges IP and
					credential, never the User. The details live in{' '}
					<PanelLink panel="abuse">Rate limits & bans</PanelLink>.
				</PanelRow>
			</PanelList>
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
					<PanelRow label="Anon">
						A signed {ANON_COOKIE_WEEKS}-week JWS cookie (<InlineCode>ANON_COOKIE_WEEKS</InlineCode>{' '}
						in <InlineCode>src/db/ops/auth/anons/consts.ts</InlineCode>, applied by{' '}
						<InlineCode>setAnonCookie</InlineCode> in{' '}
						<InlineCode>src/middleware/_set-anon-cookie.ts</InlineCode>). The JWS carries the same
						expiry, and an active Anon is re-signed after a renewal interval so the window slides
						with visits. It stays stateless until the first meaningful action creates an{' '}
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
						<InlineCode>src/db/models/email-verifications/schemas.ts</InlineCode>). A new request
						replaces the active row for that email and identity; see{' '}
						<PanelLink panel="email">Email</PanelLink> for the resend gate.
					</PanelRow>
					<PanelRow label="attempts">
						{PASSCODE_MAX_ATTEMPTS_PER_CODE} wrong codes retire the row (
						<InlineCode>PASSCODE_MAX_ATTEMPTS_PER_CODE</InlineCode> in{' '}
						<InlineCode>src/db/ops/auth/strategies/email/consts.ts</InlineCode>). The counter is
						scoped to one code generation; the next request mints a fresh row.
					</PanelRow>
					<PanelRow label="storage">
						Only the Argon2id hash is stored. A send failure archives the row immediately, so a
						retry cannot race an undelivered code.
					</PanelRow>
					<PanelRow label="cross-flow">
						One active row exists per email and identity. Sign-up and sign-in share the Anon’s code;
						reverify uses the User’s row. Anon-keyed codes verify only in the browser that requested
						them; User-keyed codes work from any signed-in device. A code stays valid until it is
						burned, expires, sign-out-all retires it, or a credential change archives it.
					</PanelRow>
					<PanelRow label="delivery">
						Development sends to Mailpit. Production uses the configured email transport.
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

			<PanelSection id="auth-sessions" title="Sessions and tokens">
				<PanelList>
					<PanelRow label="access">
						JWE, {accessTokenMinutes} minutes (
						<InlineCode>ACCESS_TOKEN_EXPIRATION_MILLISECONDS</InlineCode> in{' '}
						<InlineCode>src/db/ops/auth/tokens/consts.ts</InlineCode>). Carries{' '}
						<InlineCode>userId</InlineCode>, its <InlineCode>sessionId</InlineCode>, and the
						optional sudo expiry. It is verified by decryption with no Postgres round trip, then
						paired with the refresh JWS.
					</PanelRow>
					<PanelRow label="refresh">
						JWS, tied to the Session lifetime: the sliding <InlineCode>expiresAt</InlineCode>{' '}
						clamped to the absolute cap (<InlineCode>SESSION_ABSOLUTE_EXPIRATION_DAYS</InlineCode>{' '}
						in <InlineCode>src/db/models/sessions/consts.ts</InlineCode>). The cap is derived from
						the session’s <InlineCode>createdAt</InlineCode>, not stored as a column. The session
						stores only the nonce hash; each refresh rotates the nonce, the generation, and both
						cookies.
					</PanelRow>
					<PanelRow label="refresh grace">
						A {REFRESH_GRACE_SECONDS}-second encrypted successor nonce (
						<InlineCode>graceExpiresAt</InlineCode>, from{' '}
						<InlineCode>REFRESH_GRACE_SECONDS</InlineCode> in{' '}
						<InlineCode>src/db/ops/auth/sessions/consts.ts</InlineCode>). A token one generation
						behind replays through it; anything older revokes the session and notifies the owner. A
						future generation is rejected without revoking.
					</PanelRow>
					<PanelRow label="identity generation">
						Each User carries a monotonic generation that password change, email change,
						email-change recovery revert, and sign-out-all bump. Session creation locks the User row
						and re-checks the generation the caller observed, so a verified sign-in cannot insert a
						session after those ops commit. Reverify runs the same check before minting sudo.
						Password change on an existing password and email change also sign out other sessions
						and reissue the current device by default; unchecking the option, or a first-time
						password set, leaves sessions live.
					</PanelRow>
					<PanelRow label="cookies">
						<InlineCode>access</InlineCode>, <InlineCode>refresh</InlineCode>, and{' '}
						<InlineCode>anon</InlineCode> are httpOnly, SameSite=Lax, path{' '}
						<InlineCode>/</InlineCode>, and secure in production. Production prefixes them with{' '}
						<InlineCode>__Host-Http-</InlineCode> and omits <InlineCode>Domain</InlineCode>{' '}
						(host-only); dev uses plain names plus the branch suffix. Issuing auth cookies deletes
						the Anon cookie.
					</PanelRow>
					<PanelRow label="rollout">
						Changing a token type’s derivation invalidates every token of that type minted before
						the deploy. The README deployment checklist owns the rotation steps;{' '}
						<PanelLink panel="abuse">Rate limits & bans</PanelLink> owns the failure weights.
					</PanelRow>
				</PanelList>
				<Prose>
					A definitive invalid refresh token clears both auth cookies and continues as an Anon. Op
					control failures such as a ban refusal or auth attempt allowance denial surface as a
					direct 429 with the cookies unchanged. An infrastructure failure never looks like an
					invalid token: the request is rejected with 503 before the handler. Middleware & identity
					owns that decision table. Per-token failure weights live in{' '}
					<PanelLink panel="abuse">Rate limits & bans</PanelLink>; the table owns the states and
					weights.
				</Prose>
			</PanelSection>

			<PanelSection id="auth-sudo" title="Sudo">
				<Prose>
					Sudo is a {sudoMinutes}-minute lease (<InlineCode>SUDO_EXPIRATION_WINDOW</InlineCode> in{' '}
					<InlineCode>src/db/ops/auth/consts.ts</InlineCode>) minted into the access token after a
					fresh password or email check. Email change, password change, and account removal require
					it; a stale lease fails before any write with a reverify message.
				</Prose>
				<Prose>
					Sign-in grants the lease because the user just proved the password. Prompting for the same
					password seconds later is friction without stopping anyone who already knows it. Requiring
					an emailed code for every sudo action would break password-only recovery for people who
					lost their old inbox, so that step is deferred until a lost-email recovery flow exists.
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
						generation); then archives every Session for the User, clears the cookies, and issues a
						new Anon. Unlike single sign-out, a dead session surfaces an error and keeps the cookie
						pair. A failed nonce check keeps that strict error at weight 0: it cannot archive
						anything, and the stale state must not ban the account’s recovery path.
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
						or per row. The production Hyperdrive config must be cache-disabled: writes do not
						invalidate cached reads, so caching cannot be left to its default. Liveness queries
						contain <InlineCode>now()</InlineCode> and are uncacheable by accident; never rely on
						that for freshness.
					</PanelRow>
					<PanelRow label="remove account">
						Requires sudo. Archives the User; sessions and email verifications archive with it, and
						activities and bans re-point to the user archive. The same transaction inserts the
						current restore grant and a live anchor grant. The request leaves with a fresh Anon.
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
						No User row exists before inbox proof, so unverified email and password PII never lands
						in the database.
					</PanelRow>
					<PanelRow label="revocation">
						All-or-own only. There is no per-session revoke, because a stolen cookie could otherwise
						run a watcher loop against every new Session the owner creates.
					</PanelRow>
					<PanelRow label="at rest">
						Passcodes and refresh nonces are Argon2id hashes; the grace nonce is encrypted under a
						separate secret set. Each token purpose derives a separate key, so one derived key
						cannot stand in for another.
					</PanelRow>
					<PanelRow label="hashing">
						Password and passcode hashing runs in AuthHasher.{' '}
						<PanelLink panel="runtime">Runtime & hashing</PanelLink> owns the shard keys and durable
						bounds.
					</PanelRow>
					<PanelRow label="secrets">
						Purpose tags do not protect a shared master secret. Production needs a distinct secret
						set per token purpose, per environment, and per database; the generator is deferred.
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
