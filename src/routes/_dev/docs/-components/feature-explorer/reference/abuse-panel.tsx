/**
 * Policy prose: the table or code owns the details; state the invariant and
 * link. Name the code path behind a behavioral claim.
 * Rules: .agents/skills/wunstart/references/docs.md § Policy prose.
 */
import {
	ACTIVITIES_BASELINE_WEIGHT,
	ACTIVITIES_RETENTION_WINDOW,
	EXCESSIVE_ACTIVITIES_THRESHOLD,
	EXCESSIVE_ACTIVITIES_WINDOW_INTERVAL,
} from '#/db/models/activities/consts.ts'
import {
	PENALTY_INTERVAL_INITIAL_SECONDS,
	PENALTY_INTERVAL_MAX_SECONDS,
} from '#/db/models/bans/consts.ts'
import {
	TRUSTED_SOURCE_MAX_PER_USER,
	TRUSTED_SOURCE_WINDOW,
} from '#/db/models/trusted-sources/consts.ts'
import {PASSCODE_SENDS_PER_WINDOW} from '#/db/ops/auth/strategies/email/consts.ts'
import type {JwtFailureVerdict, TokenFailurePolicy} from '#/db/ops/auth/tokens/_jwt-utils.ts'
import {ACCESS_TOKEN_FAILURES} from '#/db/ops/auth/tokens/access-token-policies.ts'
import {ANON_TOKEN_FAILURES} from '#/db/ops/auth/tokens/anon-token-policies.ts'
import {GRACE_REPLAY_FAILURES} from '#/db/ops/auth/tokens/grace-token-policies.ts'
import {REFRESH_TOKEN_FAILURES} from '#/db/ops/auth/tokens/refresh-token-policies.ts'
import {allowRatePerWindow} from '#/db/ops/ops-error.ts'

import {CodeBlock} from '../../code-block.tsx'
import {DocDiagram} from '../../doc-diagram.tsx'
import {PanelLink, PanelReferences} from '../../doc-links.tsx'
import {
	InlineCode,
	PanelHeader,
	PanelList,
	PanelRow,
	PanelSection,
	PanelTableHeader,
	Prose,
} from '../../doc-ui.tsx'

const guardrailsChart = `flowchart LR
  request(["Server fn request"]) -->|"global lane"| global["global · network score"]
  global -->|"over limit"| laneDenied["lane 429 · request stops"]
  global -->|"pass"| identity["verifyAuth · verifyAnon"]
  identity -->|"fallback refresh"| refresh["refresh|network · own score"]
  refresh -->|"over limit"| laneDenied
  identity -->|"sign-out"| signout["sign-out|network · own score"]
  signout -->|"over limit"| laneDenied
  identity -->|"auth flow"| auth["auth|network · own score"]
  auth -->|"over limit"| laneDenied
  auth -->|"runOp"| pre{"auth op pre-check · excludes USER"}
  pre -->|"ban refusal"| log["logActivityAndHandleBans · weight + bans"]
  pre -->|"pass"| allowance{"auth attempt allowance · network / credential / account"}
  pre -->|"no allowance path"| work["op work"]
  allowance -->|"denied · weight 0"| log
  allowance -->|"pass · before hash / send"| work
  work -->|"success / failure"| log
  log -->|"control failure"| opDenied["runOp direct 429 · cookies unchanged"]
  log --> store[("activities · bans")]`

const productBanCheck = `// Inside a product op (createOpsFn)
const states = yield* assertNotBanned({
	scopes: ['USER'], // add 'IP_ADDRESS' / 'ANON' when the action enforces context
	ipAddress,
	userId,
	countTowardUserBan: true, // matches the enclosing op invocation
})

// Server fn: attribute the op activity to USER when it should count
await runOp({
	op: playRound,
	data: {userId, ipAddress, countTowardUserBan: true},
	layers: [dbLayer],
})`

const productWeightRead = `// Product-owned policy over recent active-ledger weight
const weights = yield* getBanScopeWeights({
	scopes: ['USER', 'IP_ADDRESS'],
	ipAddress,
	userId,
	lookback: Duration.days(7),
})
// Product code decides whether and how to use each scope’s weight.`

const references = [
	{
		label: 'OWASP credential stuffing prevention',
		href: 'https://cheatsheetseries.owasp.org/cheatsheets/Credential_Stuffing_Prevention_Cheat_Sheet.html',
	},
	{
		label: 'OWASP automated threats',
		href: 'https://owasp.org/www-project-automated-threats-to-web-applications/',
	},
	{
		label: 'Cloudflare rate limiting rules',
		href: 'https://developers.cloudflare.com/waf/rate-limiting-rules/',
	},
]

const threshold = EXCESSIVE_ACTIVITIES_THRESHOLD.toLocaleString('en-US')

type TokenFailureState = Exclude<JwtFailureVerdict, 'hkdf'>

const tokenStateLabels = {
	'expired': 'expired',
	'invalid': 'invalid token',
	'unknown-key-id': 'retired key (unknown key id)',
} as const satisfies Record<TokenFailureState, string>

const tokenStateOrder = {
	'invalid': 0,
	'expired': 1,
	'unknown-key-id': 2,
} as const satisfies Record<TokenFailureState, number>

const toTokenFailureRows = (
	policies: Record<TokenFailureState, TokenFailurePolicy>,
	omitted: readonly TokenFailureState[] = [],
) => {
	const omittedStates = new Set(omitted)

	// SAFETY: Object.keys widens to string; the record is keyed by the closed
	// TokenFailureState union, so every key it yields is a member.
	const keys = Object.keys(policies) as TokenFailureState[]
	const states = keys.filter((state) => !omittedStates.has(state))

	const rows = states.map((state) => {
		const {failureCause, rateAllowance} = policies[state]

		return {
			state,
			cause: failureCause,
			allowance: rateAllowance,
			weight: allowRatePerWindow(rateAllowance),
		}
	})

	// oxlint-disable-next-line unicorn/no-array-sort -- ES2023 toSorted is outside this project's lib target
	rows.sort((a, b) => b.weight - a.weight || tokenStateOrder[a.state] - tokenStateOrder[b.state])

	return rows.map(({state, cause, allowance, weight}) => ({
		state: tokenStateLabels[state],
		cause,
		allowance,
		weight,
	}))
}

const tokenFailureGroups = [
	{label: 'Access JWE', rows: toTokenFailureRows(ACCESS_TOKEN_FAILURES)},
	{label: 'Refresh JWS · refresh entry', rows: toTokenFailureRows(REFRESH_TOKEN_FAILURES)},
	{label: 'Refresh grace · replay', rows: toTokenFailureRows(GRACE_REPLAY_FAILURES, ['expired'])},
	{label: 'Anon JWS', rows: toTokenFailureRows(ANON_TOKEN_FAILURES)},
]

/** The ban scopes and penalty curve, split out to keep the panel component readable. */
function BansSection() {
	return (
		<PanelSection id="abuse-bans" title="Bans">
			<Prose>
				A ban is one temporary block on one subject scope. Each row records its scope, target,
				expiry, total weight, and evidence. Each auth pre-check supplies only the targets its flow
				guards — never <InlineCode>USER</InlineCode> — and checks current bans and recent weighted
				activity before doing any work; an IP or Anon match on a supplied target rejects
				immediately. A <InlineCode>FAILED_CREDENTIAL</InlineCode> match is exempt only when the
				request comes from a live trusted source for the resolved User — the trusted-source rule
				below; new sign-up accounts and unknown emails, recovery, and restore have no escape, so a
				credential ban applies as-is. Unauthenticated passcode requests for an existing account get
				the same credential-ban exemption while still enforcing IP/Anon bans, the resend floor, send
				weight, and attempt bounds. Authenticated account-email requests still pre-check the targets
				they supply — the request IP and, when an email is supplied, the claimed email — and reject
				on all supplied scopes; they also charge the ACCOUNT allowance before hashing or sending.
			</Prose>
			<PanelList>
				<PanelRow label="IP_ADDRESS">
					The request IP network: a <InlineCode>/64</InlineCode> for IPv6, so a client rotating
					addresses inside its own allocation cannot reset the ban, and a{' '}
					<InlineCode>/32</InlineCode> for IPv4, which keys the exact address instead of catching
					unrelated neighbours behind the same provider or office egress.{' '}
					<InlineCode>IP_NETWORK_PREFIX</InlineCode> in{' '}
					<InlineCode>src/db/helpers/ip-network.ts</InlineCode> owns the mask. Applies to every op
					that receives an IP address; the boundary rejects a request without a resolvable client
					IP.
				</PanelRow>
				<PanelRow label="FAILED_CREDENTIAL">
					The claimed email. Checked where a credential flow supplies the email target, including
					authenticated account-email requests that carry an email alongside the request IP; a match
					rejects the request on every supplied scope. The credential match is exempt only when the
					request comes from a live trusted source for the resolved User: password sign-in, passcode
					verify/sign-in, and existing-account passcode requests. New sign-up accounts/unknown
					email, recovery, restore, and authenticated email requests have no trusted-source escape.
					Signed-in credential operations and account-email requests also charge the ACCOUNT
					allowance before hashing or sending; unauthenticated passcode requests are outside the
					allowance and bounded by ban pre-checks, send weight, and request lanes. A third party can
					deny a new network one window at a time — accepted, because pre-hash rejection bounds
					hashing — and the escape is per network. The request-passcode trusted-source lookup is an
					advisory pre-check: a source can expire or be archived before hashing, the
					verification-row insert, or the send, so an in-flight request may still send one code.
					Accepted: verification re-checks the credential ban and trusted source before
					authenticating, the send stays bounded by IP/Anon bans, resend floor, send weight, and
					request lanes, and no database check can be atomic with external email delivery; a late
					recheck only narrows the window. Accepted residual: with a credential ban active, a
					trusted-source request proceeds while an unknown or untrusted one returns 429, so a caller
					on a network trusted by an account who first fills that credential ban can confirm the
					account exists and trusts that network.
				</PanelRow>
				<PanelRow label="USER">
					The signed-in User. A temporary product-action restriction, never enforced by auth
					pre-checks, refresh, reverify, password/email change, removal, or restore. Product ops
					check it through the app API below. Weight and evidence come only from activity explicitly
					attributed to <InlineCode>USER</InlineCode> (
					<InlineCode>countTowardUserBan: true</InlineCode> with a User target); IP or Anon weight
					never folds in. Removal moves the ban to <InlineCode>usersArchiveId</InlineCode>; a
					removed user’s still-valid access token is not a live <InlineCode>USER</InlineCode> target
					until restore re-attaches the ban, so product ops that must close that window require a
					live session.
				</PanelRow>
				<PanelRow label="ANON">The anonymous identity.</PanelRow>
				<PanelRow label="ARCHIVED_*">
					The archive twins (<InlineCode>ARCHIVED_USER</InlineCode> /{' '}
					<InlineCode>ARCHIVED_ANON</InlineCode>). Activities and targets follow a retired Anon or
					User while canonical <InlineCode>activity_ban_scopes</InlineCode> rows stay with the
					activity — an <InlineCode>anonsArchiveId</InlineCode> target records{' '}
					<InlineCode>ANON</InlineCode>, and a <InlineCode>usersArchiveId</InlineCode> target
					records <InlineCode>USER</InlineCode> only when the op sets{' '}
					<InlineCode>countTowardUserBan: true</InlineCode> (otherwise only its IP/credential/Anon
					attribution is stored); restoring a User converts an{' '}
					<InlineCode>ARCHIVED_USER</InlineCode> ban to <InlineCode>USER</InlineCode>, merging with
					any pre-removal ban.
				</PanelRow>
			</PanelList>
			<Prose>
				The window is {EXCESSIVE_ACTIVITIES_WINDOW_INTERVAL} and the threshold is {threshold} per
				scope (<InlineCode>src/db/models/activities/consts.ts</InlineCode>). Activity weight counts
				toward a scope only when an <InlineCode>activity_ban_scopes</InlineCode> join row records
				its canonical scope and the scope’s target column is present. Logging writes IP, credential,
				and Anon attribution from the row and omits <InlineCode>USER</InlineCode> unless the op opts
				into <InlineCode>countTowardUserBan: true</InlineCode>; the activities archive cascade moves
				attribution rows with their activity. Each scope uses only its own attributed activity:{' '}
				<InlineCode>USER</InlineCode> weight and evidence come only from explicit{' '}
				<InlineCode>USER</InlineCode> attribution and never from IP or Anon. A new ban starts at{' '}
				{PENALTY_INTERVAL_INITIAL_SECONDS} seconds at the threshold and grows exponentially with the
				window total via <InlineCode>calculatePenaltySeconds</InlineCode> in{' '}
				<InlineCode>src/db/ops/bans/penalty-time.ts</InlineCode>, capped at{' '}
				{PENALTY_INTERVAL_MAX_SECONDS} seconds (
				<InlineCode>src/db/models/bans/consts.ts</InlineCode>
				). A later activity creates or extends only bans for its attributed, targeted scopes, so a
				denied request cannot compound an unrelated ban. A refusal extends only the active bans for
				scopes its denial activity targets and counts toward: IP always, Anon when{' '}
				<InlineCode>anonId</InlineCode> is carried, User when{' '}
				<InlineCode>countTowardUserBan</InlineCode> is set; a credential-only refusal carries no
				credential target and does not extend a <InlineCode>FAILED_CREDENTIAL</InlineCode> ban.
			</Prose>
		</PanelSection>
	)
}

/** Product-action ban-state and recent-weight helpers; auth middleware never auto-applies this scope. */
function ProductActionBansSection() {
	return (
		<PanelSection id="abuse-user-bans" title="Product-action bans">
			<Prose>
				The auth layer owns abuse detection and ban state; product layers enforce product actions.
				Auth middleware never auto-applies <InlineCode>USER</InlineCode> scope, auth pre-checks
				exclude it, and auth logging never weights it. A product op decides what a restriction means
				— a game blocks playing or joining, social blocks messaging, SaaS returns a quota or limit
				response — by calling the helpers in <InlineCode>src/db/ops/bans/</InlineCode> with the
				scopes it enforces: <InlineCode>getBanStates</InlineCode> for current restriction state,{' '}
				<InlineCode>assertNotBanned</InlineCode> for the standard refusal, and{' '}
				<InlineCode>getBanScopeWeights</InlineCode> for raw recent active-ledger weight. All three
				share scope validation and target resolution through the private{' '}
				<InlineCode>_build-ban-query-targets.ts</InlineCode>.
			</Prose>
			<PanelList>
				<PanelRow label="getBanStates">
					Takes explicit selected scopes and returns one <InlineCode>BanState</InlineCode> per
					restricted scope (empty when none) in selected order, with{' '}
					<InlineCode>{'{scope, source, expiresAt, totalWeight}'}</InlineCode>. Each scope is
					evaluated independently on its own history, an active ban wins over an excessive-activity
					candidate, and no target or evidence fields are returned. Use it for a custom quota or
					limit response, and map states to client-safe copy before returning them from a server fn.
				</PanelRow>
				<PanelRow label="assertNotBanned">
					Takes the same selected scopes and returns an empty array when none is restricted, or
					fails the standard <InlineCode>RateLimitError</InlineCode> with the predicted wait
					message, which the app boundary answers as 429. On refusal, the logged activity carries
					the request IP plus only the refused scopes’ targets, and <InlineCode>USER</InlineCode>{' '}
					weight requires <InlineCode>countTowardUserBan: true</InlineCode>
					on the op invocation and assertion. Callers name only the scopes their action enforces; a
					game join can add <InlineCode>IP_ADDRESS</InlineCode> or <InlineCode>ANON</InlineCode>{' '}
					when it intends context enforcement.
				</PanelRow>
				<PanelRow label="getBanScopeWeights">
					Takes the same selected scopes plus a required positive{' '}
					<InlineCode>lookback: Duration.Duration</InlineCode> and returns{' '}
					<InlineCode>{'{scope, totalWeight: bigint}'}</InlineCode> per selected scope, with an
					explicit zero row when no activity is in range. It sums attributed weight in the active{' '}
					<InlineCode>activities</InlineCode> table over the caller lookback from the database
					clock, independently per scope, and does not search archived activities or apply a
					threshold, window, decay, or active-ban lookup — the product op owns threshold and
					response.
				</PanelRow>
				<PanelRow label="countTowardUserBan">
					An op invocation option. Logging defaults to omitting the <InlineCode>USER</InlineCode>{' '}
					attribution row; product ops set <InlineCode>countTowardUserBan: true</InlineCode> when
					their success and failure activity should contribute to <InlineCode>USER</InlineCode>{' '}
					weight and evidence. Only activity carrying a User target is attributed to{' '}
					<InlineCode>USER</InlineCode>; auth ops never set it.
				</PanelRow>
			</PanelList>
			<CodeBlock code={productBanCheck} label="Product-action ban gate" language="typescript" />
			<CodeBlock code={productWeightRead} label="Product-owned weight read" language="typescript" />
		</PanelSection>
	)
}

/** What callers see for each refusal or failure class. */
function ResponsesSection() {
	return (
		<PanelSection id="abuse-responses" title="What the caller sees">
			<PanelList>
				<PanelRow label="Limiter" labelVariant="text">
					HTTP 429 with “Slow down a bit, then try again.” The request never reaches the server
					function.
				</PanelRow>
				<PanelRow label="Ops rejection" labelVariant="text">
					HTTP 429 carrying the op’s message. <InlineCode>runOp</InlineCode> answers both a ban
					refusal and an allowance denial directly; neither is charged to the in-memory limiter. A
					ban refusal’s message is “Too many attempts. Try again in …” with the wait for the
					caller’s network, Anon, or User ban, rounded up to whole minutes; a credential-only
					refusal is generic.
				</PanelRow>
				<PanelRow label="Anticipated failure" labelVariant="text">
					HTTP 422 with the op’s client-safe message for op failures. Password and unknown-email
					failures deliberately share one message so the response does not reveal whether the
					account exists; passcode verification reports wrong, expired, and too-many-attempts
					failures distinctly; email-change recovery returns one generic failure; account restore’s
					remaining failure branches (invalid grant, expired or wrong code, taken address) return
					distinct 422 messages. Account restore’s expired-grant and already-restored outcome states
					are normal returned outcomes, not 422 errors: the capability-scoped page renders them
					directly.
				</PanelRow>
				<PanelRow label="Unexpected failure" labelVariant="text">
					HTTP 500 with a generic message. Internal details stay in the logs.
				</PanelRow>
			</PanelList>
		</PanelSection>
	)
}

/** Request limiter lanes and the accepted cross-instance residual. */
function RequestLimiterSection() {
	return (
		<PanelSection id="abuse-request-limiter" title="Request limiter">
			<Prose>
				<InlineCode>createRateLimit(max)</InlineCode> admits up to <InlineCode>max</InlineCode>{' '}
				requests per network per <InlineCode>WINDOW_MS</InlineCode> (
				<InlineCode>src/middleware/rate-limit.ts</InlineCode>). Each accepted request adds{' '}
				<InlineCode>ceil({threshold} / max)</InlineCode> to that lane’s score; a request that
				arrives while the score is already at least {threshold} or whose weight would push it above{' '}
				{threshold} is rejected with 429 without being recorded, so accepted events age out
				individually and rejected traffic cannot slide the window. The scoped auth, refresh, and
				sign-out buckets use the same formula in their own keys.
			</Prose>
			<PanelList>
				<PanelRow label="createRateLimit(150)">
					The global limiter: 150 requests per minute per network, set by{' '}
					<InlineCode>createRateLimit(150)</InlineCode> in <InlineCode>src/start.ts</InlineCode>.
				</PanelRow>
				<PanelRow label="rateLimit">
					The auth limiter: 10 requests per minute per network (<InlineCode>rateLimit</InlineCode>{' '}
					in <InlineCode>src/middleware/rate-limit.ts</InlineCode>,{' '}
					<InlineCode>{"createRateLimit(10, 'auth')"}</InlineCode>). Attach it to auth-flow
					functions. It is keyed <InlineCode>auth|&lt;network&gt;</InlineCode> with its own score
					and does not share the global key or budget; the global limiter remains the outer bound.
				</PanelRow>
				<PanelRow label="refresh bucket">
					30 fallback refresh attempts per minute per network (
					<InlineCode>REFRESH_ATTEMPTS_PER_MINUTE</InlineCode> in{' '}
					<InlineCode>src/middleware/verify-auth.ts</InlineCode>). Keyed{' '}
					<InlineCode>refresh|&lt;network&gt;</InlineCode> so it does not spend the global/auth
					score. Checked in <InlineCode>verifyAuth</InlineCode> before the refresh op; a normal
					browser refreshes about once per access-token lifetime. The lane is per-network and runs
					before the token is verified, so on a shared egress a dead pair retrying at the global
					rate can 429 other clients’ refresh fallback for the rest of the window. Per-session
					keying would need the verification the lane exists to bound.
				</PanelRow>
				<PanelRow label="sign-out bucket">
					30 sign-out requests per minute per network (
					<InlineCode>SIGN_OUT_ATTEMPTS_PER_MINUTE</InlineCode> in{' '}
					<InlineCode>src/middleware/rate-limit.ts</InlineCode>), keyed{' '}
					<InlineCode>sign-out|&lt;network&gt;</InlineCode>. Both sign-out handlers verify the
					refresh token and nonce, but sign-out cannot guess a credential and a shared egress can
					sign out several devices at once, so the lane keeps sign-out bursts off the global and
					auth score. The global limiter remains the outer bound.
				</PanelRow>
				<PanelRow label="storage">
					An in-memory <InlineCode>Map</InlineCode> in the Worker. It is per isolate, not shared
					across instances, and resets on deploy. Treat it as defense in depth, not a global edge
					limit.
				</PanelRow>
				<PanelRow label="stacking">
					Each lane has its own key and score: the global limiter uses the bare network key, the
					auth limiter <InlineCode>auth|&lt;network&gt;</InlineCode>, fallback refresh{' '}
					<InlineCode>refresh|&lt;network&gt;</InlineCode>, and sign-out{' '}
					<InlineCode>sign-out|&lt;network&gt;</InlineCode> (
					<InlineCode>addRateLimitEvent</InlineCode> with a <InlineCode>scope</InlineCode>). A
					request that passes both the global and auth limiters consumes each lane’s weight in its
					own score; no lane spends another lane’s budget.
				</PanelRow>
			</PanelList>
			<Prose>
				For a real cross-instance limit, add an edge rate-limiting rule or a shared Redis-compatible
				limiter (Redis, Valkey, Upstash). The in-memory limiter stays useful as the last local
				guard. Accepted: until one is in front, the per-target allowances and bans bound work per
				network, email, and account, but not total distributed hashing across attacker-chosen
				targets; a public deployment must supply the edge limit, shared limiter, or bot challenge.
			</Prose>
		</PanelSection>
	)
}

/** Topic docs for rate limits, activity weights, and bans. */
export function AbusePanel() {
	return (
		<>
			<PanelHeader
				title="Rate limits & bans"
				description="Request limits, weighted activity, and temporary bans."
			/>

			<PanelSection id="abuse-layers" title="Layers">
				<Prose>
					An in-memory request limiter rejects bursts, but it lives in one isolate. The
					database-backed layers are the durable bound: an auth attempt allowance bounds credential
					presentations and account sends before hashing or sending, and failure-weighted bans lock
					a subject out over a longer window. They divide the job — the allowance bounds pre-hash
					and pre-send work, the weight sets the lockout and the penalty.
				</Prose>
				<figure>
					<figcaption className="text-sm font-medium text-muted-foreground">
						Request path
					</figcaption>
					<div className="mt-2 rounded-xl border p-4">
						<DocDiagram
							source={guardrailsChart}
							label="Rate limits and bans request path"
							idPrefix="abuse-guardrails"
						/>
					</div>
				</figure>
				<PanelList>
					<PanelRow label="request limiter">
						In-memory and per isolate. Rejects bursts, resets on deploy, and is not shared across
						instances.
					</PanelRow>
					<PanelRow label="auth attempt allowance">
						Rows in <InlineCode>auth_attempts</InlineCode> count presentations per target —
						<InlineCode>NETWORK</InlineCode> (client network), <InlineCode>CREDENTIAL</InlineCode>{' '}
						(claimed email), and <InlineCode>ACCOUNT</InlineCode> (signed-in User id) — upserted
						before Argon2 or a passcode hash when charged. The upsert is one atomic statement, so a
						concurrent burst cannot pass a stale read. Successes count like failures.
						Unauthenticated credential ops charge the network row then the claimed-email row unless
						the trusted-source escape applies (only resolved-User credential ops: password sign-in
						and passcode verify/sign-in; existing-account passcode requests are outside the
						allowance but skip the credential ban; new sign-up accounts/unknown email, recovery, and
						restore have none; an unknown restore grant charges the network row only).
						Unauthenticated passcode requests are outside the allowance and bounded by ban
						pre-checks, send weight, and request lanes. Authenticated credential operations —
						password reverify, email reverify, email-change passcode verify, and signed-in passcode
						requests/sends — charge the <InlineCode>ACCOUNT</InlineCode> allowance before hashing or
						sending. A denial is answered by <InlineCode>runOp</InlineCode> as a direct 429 and adds
						no limiter weight of its own, but the request was already counted by the request lanes
						when it entered, so a retry loop still spends their budgets. Allowances and the window
						live in <InlineCode>src/db/models/auth-attempts/consts.ts</InlineCode>. The daily purge
						selects a bounded batch by cutoff and rechecks the cutoff on the outer delete, so an
						upsert that resets a row keeps its fresh count.
					</PanelRow>
					<PanelRow label="trusted source">
						Account-level <InlineCode>trusted_sources</InlineCode> rows record networks proven by a
						credential-backed success: password sign-in, passcode sign-in/sign-up, restore, and
						password/passcode reverify. The shared policy check is{' '}
						<InlineCode>skipsCredentialAttempt</InlineCode>. Trust survives sign-out, sign-out-all,
						credential changes, and session expiry; each proof slides{' '}
						<InlineCode>expiresAt</InlineCode> by {TRUSTED_SOURCE_WINDOW} (
						<InlineCode>TRUSTED_SOURCE_WINDOW</InlineCode>), a User keeps at most{' '}
						{TRUSTED_SOURCE_MAX_PER_USER} active rows (expired and excess rows archive on record),
						and account removal archives them with the User. Automatic refresh, failed attempts, and
						sign-out never record trust, and session <InlineCode>ipAddresses</InlineCode> stay
						display/audit history. Unknown emails, new sign-up accounts, recovery, restore, and
						authenticated account-email requests never take the escape.
					</PanelRow>
					<PanelRow label="bans">
						Weighted Activities create and extend a temporary block on one subject scope. This is
						the lockout: an allowance-exhausted denial carries weight 0, so it adds no weight and
						cannot raise a total or move an expiry; it can still be the activity that lands an
						already-earned ban.
					</PanelRow>
				</PanelList>
				<Prose>
					<InlineCode>src/start.ts</InlineCode> installs{' '}
					<InlineCode>createRateLimit(150)</InlineCode> on every server function. Auth server
					functions add the tighter <InlineCode>rateLimit</InlineCode> in its own{' '}
					<InlineCode>auth|&lt;network&gt;</InlineCode> bucket; sign-out uses its own scoped{' '}
					<InlineCode>signOutRateLimit</InlineCode>, and fallback refresh attempts consume a
					separate <InlineCode>refresh</InlineCode> bucket before the refresh op runs. Ops log their
					outcome through <InlineCode>createOpsFn</InlineCode>; unauthenticated credential
					presentations charge the allowance before hashing, and signed-in credential operations
					charge the account allowance before hashing or sending.
				</Prose>
			</PanelSection>

			<RequestLimiterSection />

			<PanelSection id="abuse-activities" title="Activities and weight">
				<Prose>
					Every op logs an Activity unless it opts out with <InlineCode>logOnSuccess</InlineCode> or{' '}
					<InlineCode>logOnFailure</InlineCode>. The row records the outcome, weight, IP, and the
					User, Anon, or credential behind it; canonical scope attribution lives in the{' '}
					<InlineCode>activity_ban_scopes</InlineCode> join table and archives with the activity.
					Logging derives IP, credential, and Anon attribution from the row targets and omits{' '}
					<InlineCode>USER</InlineCode> unless the op opts into{' '}
					<InlineCode>countTowardUserBan: true</InlineCode>.
				</Prose>
				<PanelList>
					<PanelRow label="baseline">
						{ACTIVITIES_BASELINE_WEIGHT} for a successful activity, derived from the threshold ÷ the
						global request limit. A successful action alone never approaches the ban threshold.
					</PanelRow>
					<PanelRow label="passcode sends">
						Each successful passcode request spends an equal share of the threshold (
						<InlineCode>allowRatePerWindow(PASSCODE_SENDS_PER_WINDOW)</InlineCode> in{' '}
						<InlineCode>src/db/ops/auth/strategies/email/request-passcode.ts</InlineCode>), so{' '}
						{PASSCODE_SENDS_PER_WINDOW} sends in one activity window reach it at{' '}
						{allowRatePerWindow(PASSCODE_SENDS_PER_WINDOW)} each. Auth logging excludes{' '}
						<InlineCode>USER</InlineCode> scope, so the weight applies to the IP plus a registered
						Anon on an anon-keyed send; a signed-in send weighs on IP only — a shared NAT can still
						be IP-banned, but the account itself is not banned and signed-in sends are bounded by
						the ACCOUNT allowance. A new ban starts at {PENALTY_INTERVAL_INITIAL_SECONDS} seconds at
						the threshold (more when the window total already exceeds it; see Bans for the curve); a
						refusal while it is active carries its full weight and extends the scopes its denial
						targets and counts toward, answered 429 per the response contract below. A refusal
						inside the rotation window (<InlineCode>rotateExpiringCodeByEmail</InlineCode> in{' '}
						<InlineCode>src/db/models/email-verifications/queries.ts</InlineCode>) mails nothing,
						carries no weight, and reports <InlineCode>TOO_SOON_SINCE_LAST_SEND</InlineCode>.
					</PanelRow>
					<PanelRow label="credential failure">
						The op’s <InlineCode>rateAllowance</InlineCode> sets the weight. Password and passcode
						ops choose it inline; token entries are tabulated under token failure weights. Which
						failures share a message is the response contract below.
					</PanelRow>
					<PanelRow label="rate-limit denial">
						Carries the full {threshold}. A denial extends active bans and can create a new
						one-minute ban for clean scopes its activity targets and counts toward (IP, Anon when
						carried, User when opted in), so a credential-only refusal never carries
						<InlineCode>failedCredential</InlineCode> and neither extends nor creates a{' '}
						<InlineCode>FAILED_CREDENTIAL</InlineCode> ban; the response is a direct 429 per the
						contract below.
					</PanelRow>
					<PanelRow label="auth attempt allowance denial">
						Zero. The auth attempt allowance bounds pre-hash work and is audited; the denial adds no
						weight, so it cannot raise a total or move an expiry. The failure weights above decide
						the lockout.
					</PanelRow>
					<PanelRow label="defect">
						Zero. A server-side defect is not user behavior and adds no weight; it cannot raise a
						total or move an expiry.
					</PanelRow>
				</PanelList>
				<Prose>
					Activities are append-only. The daily cron archives rows older than{' '}
					{ACTIVITIES_RETENTION_WINDOW} (the default in{' '}
					<InlineCode>src/db/models/activities/consts.ts</InlineCode>), and{' '}
					<InlineCode>archive-old-activities</InlineCode> runs the same path from a VPS.
				</Prose>
			</PanelSection>

			<PanelSection id="abuse-token-failures" title="Token failure weights">
				<Prose>
					Token entries classify the failure before they charge anything. The table below owns the
					verdicts, causes, and weights; the policy maps are the source of truth. The refresh entry
					also charges a wrong nonce (<InlineCode>attemptRotation</InlineCode>,{' '}
					<InlineCode>replayFromGraceToken</InlineCode>) and a future generation (
					<InlineCode>classifySession</InlineCode>); a reuse replay revokes the family (
					<InlineCode>revokeForReuse</InlineCode>), and a missing session is not charged.
				</Prose>
				<div className="overflow-hidden rounded-xl border">
					<table className="w-full text-left">
						<caption className="sr-only">Token failure policy</caption>
						<thead>
							<tr className="border-b">
								<PanelTableHeader scope="col" className="px-5 py-3">
									State
								</PanelTableHeader>
								<PanelTableHeader scope="col" className="px-5 py-3">
									Activity cause
								</PanelTableHeader>
								<PanelTableHeader scope="col" className="px-5 py-3">
									Weight
								</PanelTableHeader>
								<PanelTableHeader scope="col" className="px-5 py-3">
									Rate allowance
								</PanelTableHeader>
							</tr>
						</thead>
						{tokenFailureGroups.map((group) => (
							<tbody key={group.label}>
								<tr className="border-t">
									<PanelTableHeader colSpan={4} scope="colgroup" className="px-5 py-2">
										{group.label}
									</PanelTableHeader>
								</tr>
								{group.rows.map((row) => (
									<tr key={row.state} className="border-t align-top">
										<th scope="row" className="px-5 py-3 text-left font-normal">
											{row.state}
										</th>
										<td className="px-5 py-3 text-sm">
											<InlineCode>{row.cause}</InlineCode>
										</td>
										<td className="px-5 py-3 text-sm text-muted-foreground tabular-nums">
											{row.weight.toLocaleString('en-US')}
										</td>
										<td className="px-5 py-3 text-sm text-muted-foreground">
											{row.allowance === Infinity ? 'no charge' : `${row.allowance} per ban window`}
										</td>
									</tr>
								))}
							</tbody>
						))}
					</table>
				</div>
				<Prose>
					Rate allowance is failures per ban window; weight is the threshold divided by rate
					allowance, rounded up. Anon expired is reachable and weight 0: the middleware treats an
					expired Anon token as absent and issues a fresh identity. A missing required claim (such
					as Anon <InlineCode>exp</InlineCode>) classifies as an invalid token and is charged, not
					the weight-0 expired state. Only the grace expired row is unreachable (the grace JWE
					carries no <InlineCode>exp</InlineCode>) and omitted; its policy map still defines it.
					Token errors at the boundary fall through to <InlineCode>signAnon</InlineCode>; only
					infrastructure or fresh-sign failures throw 503. Infrastructure failures on token or
					hashing paths are logged at weight 0; an unexpected typed failure that does not conform to
					the ops-error contract still logs at baseline weight. Refresh-token outcomes follow the
					policy table: expired/unknown-key-id JWS, missing session, sign-out/sign-out-all, and
					live-session failures carry weight 0, while invalid known-key-id JWS, wrong nonce, future
					generation, and reuse replay are charged (reuse replay logs baseline weight); behavior
					lives in <PanelLink panel="auth">Auth</PanelLink>.
				</Prose>
			</PanelSection>

			<BansSection />

			<ProductActionBansSection />

			<ResponsesSection />

			<PanelReferences links={references} />
		</>
	)
}
