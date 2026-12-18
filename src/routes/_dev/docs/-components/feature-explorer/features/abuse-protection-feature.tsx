import {
	ACTIVITIES_BASELINE_WEIGHT,
	EXCESSIVE_ACTIVITIES_THRESHOLD,
	EXCESSIVE_ACTIVITIES_WINDOW_INTERVAL,
} from '#/db/models/activities/consts.ts'
import {
	PENALTY_INTERVAL_INITIAL_SECONDS,
	PENALTY_INTERVAL_MAX_SECONDS,
} from '#/db/models/bans/consts.ts'

import {CodeBlock, PromptBlock} from '../../code-block.tsx'
import {PanelLink} from '../../doc-links.tsx'
import {InlineCode, PanelList, PanelRow, PanelSection, Prose} from '../../doc-ui.tsx'
import {FeatureShell} from '../feature-blocks.tsx'

const threshold = EXCESSIVE_ACTIVITIES_THRESHOLD.toLocaleString('en-US')

const stricterLimit = `const signInRateLimit = createRateLimit(3)

export const handlePasswordSignIn = createServerFn({method: 'POST'})
	.middleware([signInRateLimit, requireAnon])
	.validator(Schema.toStandardSchemaV1(EmailPasswordCredentials))
	.handler(async ({data, context}) => {
		// run passwordSignIn, then set auth cookies
	})`

const productBanGate = `// Product op (createOpsFn)
const states = yield* assertNotBanned({
	scopes: ['USER'], // add 'IP_ADDRESS' / 'ANON' when the action enforces context
	ipAddress,
	userId,
})

// Server fn: attribute the op activity to USER when it should count
await runOp({
	op: playRound,
	data: {userId, ipAddress, countTowardUserBan: true},
	layers: [dbLayer],
})`

const captchaPrompt =
	'Add a Cloudflare Turnstile challenge as a separate add-in before the credential op after three failed credential attempts. Verify the token server-side before calling the op and record only the verification outcome in the Activity meta; keep challenge state and trust tiers out of the core tables.'

const sharedLimiterPrompt = `Replace the in-memory rate-limit store with a shared, atomic Redis-compatible service such as Redis, Valkey, or Upstash. Keep the weighted window (WINDOW_MS in src/middleware/rate-limit.ts), the ${threshold} threshold (EXCESSIVE_ACTIVITIES_THRESHOLD), the op denial penalty, and the network keying (ipNetwork in src/db/helpers/ip-network.ts); read the connection from environment config and fail open when the store is unavailable. The auth attempt allowance and Postgres bans remain the durable bounds; this layer only rejects bursts across instances.`

const customLimitPrompt = `Return a product-specific quota response for a restricted USER instead of the standard 429. In the product op, call getBanStates({scopes: ['USER'], ipAddress, userId}) from src/db/ops/bans/get-ban-states.ts, map each returned state (scope, source, expiresAt, totalWeight) to the product copy, and keep countTowardUserBan: true on the op invocation so the activity still contributes to USER weight.`

/** Catalog entry for abuse protection. Details live in the Rate limits & bans reference panel. */
export function AbuseProtectionFeature() {
	return (
		<FeatureShell
			title="Abuse protection"
			summary="Rate-limit abusive requests and ban repeat offenders."
		>
			<PanelSection id="abuse-protected" title="What is protected">
				<Prose>
					Every server function is rate-limited per client network. Auth functions add a tighter
					lane with its own score. Credential ops check existing bans before doing any work;
					unauthenticated credential presentations and signed-in credential operations charge the
					auth attempt allowance before hashing or sending.
				</Prose>
				<PanelList>
					<PanelRow label="All server functions">
						Per-network limiter installed in <InlineCode>src/start.ts</InlineCode>; the{' '}
						<PanelLink panel="abuse">Rate limits & bans reference</PanelLink> owns the limit and
						lane map.
					</PanelRow>
					<PanelRow label="Auth functions">
						A tighter per-network lane in its own score: attach <InlineCode>rateLimit</InlineCode>{' '}
						to auth-flow functions, with the global limiter as the outer bound. Passing both
						limiters charges each lane’s own budget; size and keying live in the{' '}
						<PanelLink panel="abuse">reference</PanelLink>.
					</PanelRow>
					<PanelRow label="Auth attempt allowance">
						Credential presentations and signed-in account sends are capped before hashing or
						sending: a busy office can exhaust the shared network allowance without an attack and
						stays capped until the window rolls; a denial does not lengthen a lockout. Signed-in
						credential operations charge the account target instead; unauthenticated passcode
						requests are outside the allowance and bounded by ban pre-checks, send weight, and
						request lanes. The <PanelLink panel="abuse">Rate limits & bans reference</PanelLink>{' '}
						owns the per-target counters, the known-network escape, and the window.
					</PanelRow>
					<PanelRow label="Credential ops">
						Auth pre-checks check only the targets an op supplies — the IP, plus the claimed email
						or Anon where that flow has them — for active bans and excessive activity before
						verifying anything. Auth never checks or weights <InlineCode>USER</InlineCode> scope.
					</PanelRow>
					<PanelRow label="Product actions">
						<InlineCode>USER</InlineCode> bans are product-action restrictions: pass explicit scopes
						to <InlineCode>assertNotBanned</InlineCode>, <InlineCode>getBanStates</InlineCode>, or{' '}
						<InlineCode>getBanScopeWeights</InlineCode> (for example{' '}
						<InlineCode>['USER']</InlineCode>) and set{' '}
						<InlineCode>countTowardUserBan: true</InlineCode> when the action’s activity should feed{' '}
						<InlineCode>USER</InlineCode> weight. The section below shows the gate.
					</PanelRow>
					<PanelRow label="Failures">
						Ops log an Activity by default; <InlineCode>verifyAccess</InlineCode>,{' '}
						<InlineCode>verifyAnon</InlineCode>, and <InlineCode>signAnon</InlineCode> skip the
						success row. Enough weight within {EXCESSIVE_ACTIVITIES_WINDOW_INTERVAL} (
						<InlineCode>EXCESSIVE_ACTIVITIES_WINDOW_INTERVAL</InlineCode>) creates a temporary ban,
						which can extend up to {PENALTY_INTERVAL_MAX_SECONDS} seconds (
						<InlineCode>PENALTY_INTERVAL_MAX_SECONDS</InlineCode> in{' '}
						<InlineCode>src/db/models/bans/consts.ts</InlineCode>).
					</PanelRow>
				</PanelList>
			</PanelSection>

			<PanelSection id="abuse-tighten" title="Tighten one endpoint">
				<Prose>
					Wrap the server function with a limiter sized for that endpoint. Three per minute is
					stricter than the shared auth limit.
				</Prose>
				<CodeBlock code={stricterLimit} label="Endpoint rate limit" language="typescript" />
				<Prose>
					The limiter is in-memory and per isolate. Without a <InlineCode>scope</InlineCode>{' '}
					argument it adds to the global per-network score; pass a scope for a dedicated bucket. It
					rejects bursts in front of the op; it is not a shared limit. Pair it with an edge
					rate-limiting rule or a shared Redis-compatible limiter for that.
				</Prose>
			</PanelSection>

			<PanelSection id="abuse-product-bans" title="Gate a product action">
				<Prose>
					Auth middleware never enforces a <InlineCode>USER</InlineCode> ban. Decide what a
					restriction means in the product — a game blocks playing or joining, social blocks
					messaging, SaaS returns a quota or limit response — and check it inside the product op
					with explicit scopes. Pass a <InlineCode>scopes</InlineCode> list of{' '}
					<InlineCode>['USER']</InlineCode> checks only the User; add{' '}
					<InlineCode>IP_ADDRESS</InlineCode> or <InlineCode>ANON</InlineCode> when the action also
					enforces request context. Without <InlineCode>countTowardUserBan: true</InlineCode> on the
					op invocation, the op’s own activity will not feed or extend the{' '}
					<InlineCode>USER</InlineCode> scope.
				</Prose>
				<CodeBlock code={productBanGate} label="Product-action ban gate" language="typescript" />
				<Prose>
					<InlineCode>assertNotBanned</InlineCode> returns an empty array when none of the selected
					scopes is restricted, or fails the standard rate-limit refusal (429 with the predicted
					wait). For a custom quota or limit payload, call <InlineCode>getBanStates</InlineCode>{' '}
					instead and map each restricted scope’s state (scope, source, expiry, and total weight) to
					client-safe copy. For product-owned thresholds over raw recent weight, call{' '}
					<InlineCode>getBanScopeWeights</InlineCode> with the same scopes and a required positive{' '}
					<InlineCode>lookback: Duration.Duration</InlineCode>: it sums attributed weight in the
					active <InlineCode>activities</InlineCode> table over that lookback from the database
					clock and returns a weight or explicit zero per selected scope, with no threshold, window,
					ban lookup, or archive history. The{' '}
					<PanelLink panel="abuse">Rate limits & bans reference</PanelLink> owns the API fields and
					scope rules.
				</Prose>
			</PanelSection>

			<PanelSection id="abuse-bans" title="Bans and weight">
				<Prose>
					A ban blocks one subject scope: the IP network, the email a failed attempt claimed, an
					Anon, a User, or an archive twin. Each row records its scope, target, expiry, total
					weight, and evidence. Logging extends any active ban for an implicated scope and creates
					bans from that scope’s own attributed activity. Archived identities keep their bans.
				</Prose>
				<PanelList>
					<PanelRow label="threshold">
						{threshold} weighted Activities within {EXCESSIVE_ACTIVITIES_WINDOW_INTERVAL} per scope
						(<InlineCode>EXCESSIVE_ACTIVITIES_THRESHOLD</InlineCode> and{' '}
						<InlineCode>EXCESSIVE_ACTIVITIES_WINDOW_INTERVAL</InlineCode> in{' '}
						<InlineCode>src/db/models/activities/consts.ts</InlineCode>).
					</PanelRow>
					<PanelRow label="penalty">
						{PENALTY_INTERVAL_INITIAL_SECONDS} seconds at the threshold, growing exponentially as
						the window total accumulates (<InlineCode>calculatePenaltySeconds</InlineCode>), capped
						at {PENALTY_INTERVAL_MAX_SECONDS} seconds (
						<InlineCode>PENALTY_INTERVAL_INITIAL_SECONDS</InlineCode> and{' '}
						<InlineCode>PENALTY_INTERVAL_MAX_SECONDS</InlineCode> in{' '}
						<InlineCode>src/db/models/bans/consts.ts</InlineCode>).
					</PanelRow>
					<PanelRow label="weight">
						{ACTIVITIES_BASELINE_WEIGHT} (<InlineCode>ACTIVITIES_BASELINE_WEIGHT</InlineCode>) for a
						success. Credential failures use the op’s rate allowance, so a wrong password costs far
						more than a page read. A ban refusal carries the full threshold; an allowance-exhausted
						denial carries zero.
					</PanelRow>
					<PanelRow label="attributed scopes">
						Weight counts toward a scope only when an <InlineCode>activity_ban_scopes</InlineCode>{' '}
						join row records its canonical scope and its target column is present. A retired
						identity still records its active scope (<InlineCode>usersArchiveId</InlineCode> →{' '}
						<InlineCode>USER</InlineCode>, <InlineCode>anonsArchiveId</InlineCode> →{' '}
						<InlineCode>ANON</InlineCode>); the activities archive cascade moves attribution rows
						with their activity.
					</PanelRow>
					<PanelRow label="own history">
						Each scope counts only its own attributed activity: IP or Anon weight never folds into a
						USER ban, and one scope’s evidence never answers for another. Auth logging omits{' '}
						<InlineCode>USER</InlineCode>; product ops opt in with{' '}
						<InlineCode>countTowardUserBan: true</InlineCode> when the activity carries a User
						target.
					</PanelRow>
					<PanelRow label="known IP">
						A failed-credential ban rejects a new network but lets the account owner sign in from a
						network already on the User, and existing sessions keep working. Only unauthenticated
						credential ops with a resolved User take this escape; sign-up/unknown email, recovery,
						and restore have none. Authenticated account-email requests use the ACCOUNT allowance
						instead. A third party can still deny a new network one window at a time; that is the
						accepted cost of rejecting before hashing.
					</PanelRow>
				</PanelList>
			</PanelSection>

			<div className="mt-10 border-t pt-6">
				<p className="text-base font-medium">Full reference</p>
				<p className="mt-2 text-base leading-relaxed text-muted-foreground">
					See the <PanelLink panel="abuse">Rate limits & bans reference</PanelLink> for limiter
					math, every ban scope, and the response contract.
				</p>
			</div>

			<PanelSection id="abuse-extend" title="Extension prompts" className="border-t pt-6">
				<PromptBlock title="Add a CAPTCHA challenge" prompt={captchaPrompt} />
				<PromptBlock title="Add a shared rate limiter" prompt={sharedLimiterPrompt} />
				<PromptBlock title="Return a custom limit response" prompt={customLimitPrompt} />
			</PanelSection>
		</FeatureShell>
	)
}
