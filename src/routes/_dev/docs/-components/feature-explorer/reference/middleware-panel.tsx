/**
 * Policy prose: the table or code owns the details; state the invariant and
 * link. Name the code path behind a behavioral claim.
 * Rules: .agents/skills/wunstart/references/docs.md § Policy prose.
 */
import {ExternalDocLink} from '#/components/global/external-doc-link.tsx'

import {PanelReferences} from '../../doc-links.tsx'
import {InlineCode, PanelHeader, PanelList, PanelRow, PanelSection, Prose} from '../../doc-ui.tsx'

/** Middleware grouped by where it runs. */
const middlewareLayers = [
	{
		label: 'Request',
		items: [
			{
				name: 'securityHeaders',
				description:
					'Runs first and redirects a deployed, non-loopback HTTP request to HTTPS (308) before anything validates or renders. It reads the request URL scheme and ignores X-Forwarded-Proto because Workers is the runtime. Loopback hosts — localhost, *.localhost, trailing-dot aliases, 127.0.0.0/8, 0.0.0.0, [::1], and IPv4-mapped IPv6 loopback — skip the redirect, HSTS, and CSP upgrade. Owns X-Content-Type-Options: nosniff, Referrer-Policy: strict-origin-when-cross-origin, and X-Frame-Options: DENY on every response Start handles; server functions also get a restrictive CSP, and documents get the document CSP (nonce-based in production builds; development allows inline/eval and the HMR socket, plus upgrade-insecure-requests only on a deployed non-loopback response), Cache-Control: no-store, and Vary: Cookie. Adds one-year HSTS with includeSubDomains only to HTTPS deployed non-loopback responses. The nonce reaches the router through the Start context. Static assets are answered before Start runs and use public/_headers; server functions keep their own no-store default.',
			},
			{
				name: 'csrfMiddleware',
				description:
					'Server functions only. Rejects a state-changing call without a valid CSRF token.',
			},
			{
				name: 'sanitizeErrors',
				description:
					'Ops errors become 422 responses with their client-safe message. Known server errors keep their status and message; everything else becomes a generic 500 with the cause kept for logs. This request pass covers router requests; sanitizeServerFnErrors applies the same mapping inside every server function.',
			},
		],
	},
	{
		label: 'Function',
		items: [
			{
				name: 'sanitizeServerFnErrors',
				description:
					'Sanitizes handler and middleware rejections before the framework serializes them as an error result; an unexpected failure is logged on the server and returns generic 500 copy, never the raw error text or a 200 error envelope.',
			},
			{
				name: 'serverFnNoStore',
				description:
					'Sets Cache-Control: no-store on every server-function response. An endpoint that is genuinely public and cacheable overrides it explicitly and owns the full policy, including Vary; cookies alone do not make a response private.',
			},
			{
				name: 'createRateLimit(150)',
				description:
					'In-memory per-network limit. The global limiter is installed in src/start.ts; the auth, refresh, and sign-out lanes use their own keys and scoring, and Rate limits & bans owns that map.',
			},
			{
				name: 'verifyAnon',
				description:
					'Runs verifyAuth, verifies the Anon token and renews it while active, or issues a fresh Anon. Auth and Anon identity live on the context.',
			},
		],
	},
]

/** What identity resolution does for each kind of token result. */
const identityOutcomes = [
	{
		situation: 'Valid access token',
		outcome: 'Authenticated context. The access token is checked without a database round trip.',
	},
	{
		situation: 'Access token missing or invalid, refresh valid',
		outcome:
			'The refresh path rotates the session nonce and both token cookies for the current generation; a one-generation-behind token replays through the grace slot without rotating.',
	},
	{
		situation: 'No auth tokens',
		outcome:
			'The Anon token is verified and renewed while active, or a fresh Anon is issued (setAnonCookie in src/middleware/_set-anon-cookie.ts); the Auth panel owns the lifetime.',
	},
	{
		situation: 'AuthTokenError',
		outcome:
			'A definitive refresh-token failure clears both auth cookies and continues as an Anon; an invalid access token alone falls through to refresh first. Token verdicts and weights live in Rate limits & bans.',
		mono: true,
	},
	{
		situation: 'DeadSessionError',
		outcome:
			'Both cookies are present, the access token is valid, and its refresh pair is unusable or names a different session. Both cookies are cleared with no refresh fallback, and the request continues as an Anon.',
		mono: true,
	},
	{
		situation: 'KnownServerError',
		outcome:
			'Direct op control failures, such as a ban refusal or auth attempt allowance 429, or an exhausted-retry 503, propagate untouched without clearing cookies. verifyAuth and verifyAnon rethrow KnownServerError first; the request does not fall through to an Anon. Refresh checks IP scope only: a USER ban never refuses refresh or auth, and an IP refusal keeps the cookies.',
		mono: true,
	},
	{
		situation: 'Anything else',
		outcome:
			'Initial verification or fresh Anon signing throws 503 and no server function runs; a failed best-effort Anon renewal keeps the current verified token.',
	},
] satisfies Array<{situation: string; outcome: string; mono?: boolean}>

/** Guards read the verified context and never re-verify tokens. */
const guards = [
	{
		name: 'requireAuth',
		description: 'Returns 401 when no verified auth context exists.',
	},
	{
		name: 'requireAnon',
		description: 'Returns 400 when the caller is signed in.',
	},
	{
		name: 'requireAnonRegistered',
		description: 'Requires an Anon that already has a database row.',
	},
]

export function MiddlewarePanel() {
	return (
		<>
			<PanelHeader
				title="Middleware & identity"
				description="How every server function resolves who is asking, and what happens when auth cannot be verified."
			/>

			<PanelSection id="middleware-chain" title="The chain">
				<Prose>
					Middleware runs in two passes. Request middleware wraps every request; function middleware
					runs before every server function. The order is deliberate.
				</Prose>
				<div className="grid gap-4 md:grid-cols-2">
					{middlewareLayers.map((layer) => (
						<section
							key={layer.label}
							aria-label={`${layer.label} middleware`}
							className="overflow-hidden rounded-xl border"
						>
							<header className="border-b px-5 py-4">
								<h6 className="text-base font-medium">{layer.label} middleware</h6>
							</header>
							<ul>
								{layer.items.map((item) => (
									<li key={item.name} className="border-t px-5 py-4">
										<code className="font-mono text-sm text-foreground">{item.name}</code>
										<p className="mt-1 text-base leading-relaxed text-muted-foreground">
											{item.description}
										</p>
									</li>
								))}
							</ul>
						</section>
					))}
				</div>

				<Prose>
					On the client, <InlineCode>serverFnFetch</InlineCode> rejects responses Start did not tag
					(leaving only redirect and not-found JSON) with generic copy, so an edge or proxy error
					cannot become a server-fn result or an HTML error message.{' '}
					<InlineCode>markServerFnErrors</InlineCode> marks server-fn rejections as user-facing, and
					forms and toasts show that sanitized message or fall back to generic copy for client
					errors.
				</Prose>

				<Prose>
					Every handler gets the verified context: <InlineCode>ipAddress</InlineCode>,{' '}
					<InlineCode>userAgent</InlineCode>, <InlineCode>country</InlineCode>,{' '}
					<InlineCode>city</InlineCode>, <InlineCode>region</InlineCode>,{' '}
					<InlineCode>timezone</InlineCode>, <InlineCode>auth</InlineCode>, and{' '}
					<InlineCode>anon</InlineCode>.
				</Prose>

				<Prose>
					TanStack Start documents request middleware, function middleware, and{' '}
					<InlineCode>createMiddleware</InlineCode> in its{' '}
					<ExternalDocLink href="https://tanstack.com/start/latest/docs/framework/react/guide/middleware">
						middleware guide
					</ExternalDocLink>
					.
				</Prose>
			</PanelSection>

			<PanelSection id="identity-outcomes" title="Identity outcomes">
				<Prose>
					An outage never looks like an invalid token. That distinction decides whether cookies are
					cleared, left unchanged, or the request is rejected with 503.
				</Prose>
				<PanelList>
					{identityOutcomes.map((item) => (
						<PanelRow
							key={item.situation}
							label={item.situation}
							width="medium"
							labelVariant={item.mono ? 'code' : 'text'}
						>
							{item.outcome}
						</PanelRow>
					))}
				</PanelList>
			</PanelSection>

			<PanelSection id="middleware-guards" title="Guards">
				<Prose>
					Every server function picks a preconfigured builder from{' '}
					<InlineCode>src/server-fns/_create-server-fn.ts</InlineCode>, which bakes in one of these
					guards: <InlineCode>createAuthenticatedServerFn</InlineCode>,{' '}
					<InlineCode>createAnonServerFn</InlineCode>, or{' '}
					<InlineCode>createAnonRegisteredServerFn</InlineCode>. The lone guardless exception is{' '}
					<InlineCode>handleVerifyAuth</InlineCode>, the session probe that must accept signed-in
					and Anon callers; it calls <InlineCode>createServerFn</InlineCode> directly under an
					inline <InlineCode>wunstart/server-fn-builders</InlineCode> disable with its reason. A
					public flow that only serves Anons still uses an anon builder. Guards read the
					already-verified context; they do not re-verify tokens.
				</Prose>
				<PanelList>
					{guards.map((guard) => (
						<PanelRow key={guard.name} label={guard.name}>
							{guard.description}
						</PanelRow>
					))}
				</PanelList>
			</PanelSection>

			<PanelSection id="middleware-ip" title="Client IP">
				<Prose>
					The request boundary reads <InlineCode>cf-connecting-ip</InlineCode>, which Cloudflare
					overwrites, then the runtime socket address. The socket is the client only on a directly
					exposed Node process; behind a local proxy it is the proxy, so a proxied deployment must
					supply its own overwriting header. Production rejects a request with no valid client IP
					instead of inventing one; a per-deployment source setting is deferred.
				</Prose>
				<PanelList>
					<PanelRow label="trusted header">
						Only <InlineCode>cf-connecting-ip</InlineCode> is read. Cloudflare overwrites it at the
						edge; <InlineCode>X-Forwarded-For</InlineCode> and <InlineCode>Forwarded</InlineCode>{' '}
						are ignored because a client can forge them behind a naive proxy.
					</PanelRow>
					<PanelRow label="fallback">
						The runtime socket address when one is exposed. Development falls back to{' '}
						<InlineCode>127.0.0.1</InlineCode>; production returns 503 rather than storing a
						placeholder.
					</PanelRow>
					<PanelRow label="stored address">
						The full address is stored and shown in Settings and security emails. Bans, activities,
						trusted sources, and the limiter key its network through{' '}
						<InlineCode>ipNetwork</InlineCode>; the trusted-source lookup matches that same network
						key (<InlineCode>src/db/helpers/ip-network.ts</InlineCode>), so displayed history stays
						exact.
					</PanelRow>
					<PanelRow label="system ops">
						<InlineCode>0.0.0.0</InlineCode> marks a system operation with no client. It is never
						recorded or honored as a trusted source and never reaches a user request.
					</PanelRow>
				</PanelList>
			</PanelSection>

			<PanelSection id="middleware-cookies" title="Cookies">
				<Prose>
					Auth and Anon cookies are <InlineCode>httpOnly</InlineCode>,{' '}
					<InlineCode>sameSite: &apos;lax&apos;</InlineCode>, scoped to <InlineCode>/</InlineCode>,
					and secure in production. Production defaults to host-only{' '}
					<InlineCode>__Host-Http-</InlineCode> names: the browser requires{' '}
					<InlineCode>Secure</InlineCode>, <InlineCode>HttpOnly</InlineCode>, and{' '}
					<InlineCode>Path=/</InlineCode>, and rejects any <InlineCode>Domain</InlineCode>, so the
					cookie is sent only to the exact host. Issuing an auth session deletes the Anon cookie;
					signing out deletes the auth cookies and issues a fresh Anon.
				</Prose>
				<Prose>
					Production stays host-only (<InlineCode>__Host-Http-</InlineCode>) until the access JWE
					binds the session: a production build rejects <InlineCode>VITE_COOKIE_DOMAIN</InlineCode>,
					because Vite would inline the value into the Worker and switch to{' '}
					<InlineCode>__Http-</InlineCode> cookies shared across that{' '}
					<InlineCode>Domain</InlineCode>. In development, plain names carry a per-branch suffix
					because cookies ignore ports; no domain is needed.
				</Prose>
			</PanelSection>

			<PanelSection id="anon-identity" title="Anon identity">
				<Prose>
					An Anon is a signed JWS in the <InlineCode>anon</InlineCode> cookie carrying{' '}
					<InlineCode>id</InlineCode>, <InlineCode>createdAt</InlineCode>,{' '}
					<InlineCode>iat</InlineCode>, <InlineCode>exp</InlineCode>,{' '}
					<InlineCode>ipAddresses</InlineCode>, <InlineCode>userAgents</InlineCode>,{' '}
					<InlineCode>countries</InlineCode>, <InlineCode>cities</InlineCode>,{' '}
					<InlineCode>regions</InlineCode>, and <InlineCode>registered</InlineCode>. It stays
					stateless until the first passcode request materializes an <InlineCode>anons</InlineCode>{' '}
					row and flips <InlineCode>registered</InlineCode>.
				</Prose>
				<Prose>
					<InlineCode>createdAt</InlineCode> is the identity birth and survives;{' '}
					<InlineCode>iat</InlineCode> rotates on issuance. At sign-up the row archives with the new{' '}
					<InlineCode>userId</InlineCode>, and its activities and bans re-point to the archive. Say
					Anon, never Guest.
				</Prose>
			</PanelSection>

			<PanelReferences
				links={[
					{
						label: 'TanStack Start middleware',
						href: 'https://tanstack.com/start/latest/docs/framework/react/guide/middleware',
					},
					{
						label: 'TanStack Start server functions',
						href: 'https://tanstack.com/start/latest/docs/framework/react/guide/server-functions',
					},
				]}
			/>
		</>
	)
}
