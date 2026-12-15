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

const captchaPrompt =
	'Add a Cloudflare Turnstile challenge after three failed credential attempts. Verify the token server-side before the credential op and store only the verification outcome on the Activity.'

const sharedLimiterPrompt = `Replace the in-memory rate-limit store with a shared, atomic Redis-compatible service such as Redis, Valkey, or Upstash. Keep the weighted window (WINDOW_MS in src/middleware/rate-limit.ts), the ${threshold} threshold (EXCESSIVE_ACTIVITIES_THRESHOLD), the op denial penalty, and the network keying (ipNetwork in src/db/helpers/ip-network.ts); read the connection from environment config and fail open when the store is unavailable. The auth attempt allowance and Postgres bans remain the durable bounds; this layer only rejects bursts across instances.`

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
					unauthenticated credential presentations charge the auth attempt allowance before any
					hashing.
				</Prose>
				<PanelList>
					<PanelRow label="All server functions">
						150 requests per minute per network, set by{' '}
						<InlineCode>createRateLimit(150)</InlineCode> in <InlineCode>src/start.ts</InlineCode>.
					</PanelRow>
					<PanelRow label="Auth functions">
						The auth limiter allows 10 requests per minute per network (
						<InlineCode>{"createRateLimit(10, 'auth')"}</InlineCode> in{' '}
						<InlineCode>src/middleware/rate-limit.ts</InlineCode>) in its own{' '}
						<InlineCode>auth|&lt;network&gt;</InlineCode> score. Passing both limiters charges each
						lane’s own budget; the auth lane does not draw on the global score. Attach{' '}
						<InlineCode>rateLimit</InlineCode> to auth-flow functions; the global limiter remains
						the outer bound.
					</PanelRow>
					<PanelRow label="Auth attempt allowance">
						Unauthenticated credential presentations are capped before any hashing, so a busy office
						can exhaust the shared network allowance without an attack and stays capped until the
						window rolls; a denial does not lengthen a lockout. The{' '}
						<PanelLink panel="abuse">Rate limits & bans reference</PanelLink> owns the per-target
						counters, the known-network escape, and the window.
					</PanelRow>
					<PanelRow label="Credential ops">
						Check the IP, the claimed email, the User, and the Anon for active bans and excessive
						activity before verifying anything.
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

			<PanelSection id="abuse-bans" title="Bans and weight">
				<Prose>
					A ban blocks one scope: the IP, the email a failed attempt claimed, a User, or an Anon.
					Archived identities keep their bans. A later activity extends only a ban of its own scope.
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
					<PanelRow label="known IP">
						A failed-credential ban rejects a new network but lets the account owner sign in from a
						network already on the User, and existing sessions keep working. A third party can still
						deny a new network one window at a time; that is the accepted cost of rejecting before
						hashing.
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
			</PanelSection>
		</FeatureShell>
	)
}
