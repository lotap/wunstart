/**
 * Policy prose: the table or code owns the details; state the invariant and
 * link. Name the code path behind a behavioral claim.
 * Rules: .agents/skills/wunstart/references/docs.md § Policy prose.
 */
import {CodeBlock} from '../../code-block.tsx'
import {PanelLink, PanelReferences} from '../../doc-links.tsx'
import {DocBulletList, InlineCode, PanelHeader, PanelSection, Prose} from '../../doc-ui.tsx'

/** Worker entry shown in the runtime reference. */
const workerEntry = `import handler from '@tanstack/react-start/server-entry'

export {AuthHasher} from './durable-objects/auth-hasher.ts'

export default {
	fetch: handler.fetch,
	scheduled, // defined above in this module
}`

/** Cloudflare bindings used by the app. */
const bindings = [
	{
		name: 'HYPERDRIVE',
		description:
			'Postgres connection pool in production. Local development uses DATABASE_URL directly.',
	},
	{
		name: 'EMAIL',
		description: 'Cloudflare send_email binding. The dev transport uses Mailpit instead.',
	},
	{
		name: 'AUTH_HASHER',
		description:
			'Durable Object binding for Argon2id hashing of passwords, passcodes, and recovery/restore codes.',
	},
]

/** Why password hashing runs outside the request Worker. */
const hashingFacts = [
	'Workers allows 10 ms of CPU per request on the free plan; Argon2id needs about 700 ms at the current parameters.',
	'The AuthHasher Durable Object has a 30 s budget, so one hash costs about 2% of it.',
	'_hasher-key.ts owns two namespaced keys: authenticated hashing uses user:<userId>; every unauthenticated pre-auth hash uses net:<HMAC-SHA-256(ipNetwork(ipAddress))> keyed by the single HASHER_SHARD_SECRET through withPreAuthHashing, so a known email cannot target a victim’s shard and clearing cookies does not create new shards.',
	'Parameters live in _hashing-config.ts: m=65536, t=3, p=1, dkLen=32. Password sign-in returns a rehash hand-off to the host, which schedules it with Workers waitUntil (outside Workers it logs a scheduler failure instead of detaching work; if waitUntil rejects it awaits the rehash before logging). Password reverify rehashes inline best-effort after a correct password, catching/logging failure so it cannot block the sudo mint.',
]

export function RuntimePanel() {
	return (
		<>
			<PanelHeader
				title="Runtime & hashing"
				description="The Worker entry, its bindings, and the Durable Object that keeps password and code hashing off the request CPU budget."
			/>

			<PanelSection id="worker-entry" title="Worker entry">
				<Prose>
					<InlineCode>src/server.ts</InlineCode> is the Worker entry declared by the Alchemy{' '}
					<InlineCode>Website.Vite</InlineCode> (<InlineCode>main</InlineCode>). It re-exports the
					hasher Durable Object and exports the Start fetch handler plus a scheduled cron. The daily
					job runs at 06:30 UTC: it archives activities past the retention window, deletes
					auth-attempt rows (network, claimed-email, and account targets) past their retention
					window, hard-deletes restore grants past the retention window beyond their expiry, scrubs
					expired recovery-anchor addresses past their retention window, and archives expired
					email-verification rows past their retention window. See{' '}
					<PanelLink panel="abuse">Rate limits & bans</PanelLink> and{' '}
					<PanelLink panel="auth">Auth</PanelLink> for the owners.
				</Prose>
				<CodeBlock code={workerEntry} label="src/server.ts (excerpt)" language="typescript" />

				<Prose>
					<InlineCode>bun run archive-old-activities</InlineCode>,{' '}
					<InlineCode>bun run purge-auth-attempts</InlineCode>,{' '}
					<InlineCode>bun run purge-restore-grants</InlineCode>, and{' '}
					<InlineCode>bun run scrub-expired-recovery-anchors</InlineCode>, and{' '}
					<InlineCode>bun run archive-expired-email-verifications</InlineCode> are the same five
					jobs for a VPS cron. They read an exported <InlineCode>DATABASE_URL</InlineCode> first,
					then <InlineCode>.env.local</InlineCode>, then <InlineCode>.env</InlineCode>, because
					production may have no env files.
				</Prose>
			</PanelSection>

			<PanelSection id="runtime-bindings" title="Bindings and secrets">
				<Prose>
					Bindings come from <InlineCode>src/infra/website.ts</InlineCode>,{' '}
					<InlineCode>src/infra/hyperdrive.ts</InlineCode>, and the email seam;{' '}
					<InlineCode>src/env.d.ts</InlineCode> types them for{' '}
					<InlineCode>cloudflare:workers</InlineCode>.
				</Prose>
				<dl className="grid gap-4 sm:grid-cols-3">
					{bindings.map((binding) => (
						<div key={binding.name} className="flex flex-col gap-1 border-t pt-3">
							<dt>
								<code className="font-mono text-sm text-foreground">{binding.name}</code>
							</dt>
							<dd className="text-base leading-relaxed text-muted-foreground">
								{binding.description}
							</dd>
						</div>
					))}
				</dl>

				<Prose>
					The four token secret rings are required in development:{' '}
					<InlineCode>ACCESS_TOKEN_SECRETS</InlineCode>, <InlineCode>ANON_TOKEN_SECRETS</InlineCode>
					, <InlineCode>REFRESH_TOKEN_SECRETS</InlineCode>, and{' '}
					<InlineCode>REFRESH_GRACE_TOKEN_SECRETS</InlineCode>. Each binding is a versioned JSON key
					ring whose <InlineCode>current</InlineCode> signs new tokens and whose{' '}
					<InlineCode>previous</InlineCode> entries verify. Provision the same four variables in
					production in a deploy layer read by <InlineCode>bun run alchemy</InlineCode> — by default
					the Varlock-encrypted <InlineCode>.env.production.local</InlineCode> written by{' '}
					<InlineCode>generate-secrets</InlineCode>, or a provider layer — using distinct rings per
					token purpose, environment, and database (<PanelLink panel="auth">Auth</PanelLink> owns
					the rule). Operator key ids are unique within a ring and capped by their serialized JWT{' '}
					<InlineCode>kid</InlineCode> header bytes at{' '}
					<InlineCode>MAX_TOKEN_KEY_ID_BYTES</InlineCode> because the unencrypted header travels in
					every cookie; <InlineCode>bun run check:cookies</InlineCode> exercises that maximum.
					Pre-auth hasher shard names use a separate single{' '}
					<InlineCode>HASHER_SHARD_SECRET</InlineCode> HMAC key, not a token ring; it is required in
					development and production and must not reuse a token secret. Rotating it with{' '}
					<InlineCode>
						bun run generate-secrets --rotate-hasher --out .env.production.local
					</InlineCode>{' '}
					remaps pre-auth shards, which is harmless because AuthHasher has no durable state. With{' '}
					<InlineCode>.env.provider</InlineCode> active, generator rotations require the configured
					adapter.
				</Prose>
			</PanelSection>

			<PanelSection id="app-factory" title="App factory">
				<Prose>
					<InlineCode>src/start.ts</InlineCode> builds the Start instance with request and function
					middleware. <InlineCode>src/router.tsx</InlineCode> creates the router and wires it to
					TanStack Query, route errors, scroll restoration, preloading, and view transitions. The
					Start plugin emits <InlineCode>routeTree.gen.ts</InlineCode>; never hand-edit it.
				</Prose>
			</PanelSection>

			<PanelSection id="password-hashing" title="Argon2 hashing">
				<Prose>
					Password, passcode, and recovery/restore code hashing runs in{' '}
					<InlineCode>AuthHasher</InlineCode>, not in the request Worker. The op asks for a stub,
					and the layer addresses the authenticated User shard or the HMAC-keyed client network
					shard for pre-auth hashing (<InlineCode>_hasher-key.ts</InlineCode>); pre-auth hashes pass
					through <InlineCode>withPreAuthHashing</InlineCode> (
					<InlineCode>_pre-auth-hasher.ts</InlineCode>) to resolve the HMAC-keyed network key.
				</Prose>
				<DocBulletList>
					{hashingFacts.map((fact) => (
						<li key={fact}>{fact}</li>
					))}
				</DocBulletList>
			</PanelSection>

			<PanelSection id="wasm-kernel" title="Wasm kernel">
				<Prose>
					<InlineCode>src/durable-objects/argon2-do-hasher.wasm</InlineCode> is committed. Dev,
					build, and deploy never need Rust. Rebuild it only after editing{' '}
					<InlineCode>crates/</InlineCode>, with <InlineCode>bun run build:wasm</InlineCode>, and
					commit the rebuilt kernel with the source change. The pre-commit hook blocks a{' '}
					<InlineCode>crates/</InlineCode> change without a staged wasm file. Never hand-edit the
					kernel.
				</Prose>
			</PanelSection>

			<PanelSection id="effect-services" title="Effect services">
				<Prose>
					Services are <InlineCode>Context.Service</InlineCode> tags; layers are provided per run by{' '}
					<InlineCode>runOp</InlineCode> or by the middleware (<InlineCode>dbLayer</InlineCode>,{' '}
					<InlineCode>authLayer</InlineCode>, <InlineCode>emailLayer</InlineCode>). The one layer an
					op scopes itself is <InlineCode>HashingStub.layer(name)</InlineCode> around its hashing
					work — the tag and layer factory travel with the module — using{' '}
					<InlineCode>userHasherKey</InlineCode> or <InlineCode>withPreAuthHashing</InlineCode>.{' '}
					<InlineCode>cloudflare:workers</InlineCode> is imported lazily so modules stay importable
					outside the Workers runtime.
				</Prose>
			</PanelSection>

			<PanelReferences
				links={[
					{
						label: 'Cloudflare Durable Objects',
						href: 'https://developers.cloudflare.com/durable-objects/',
					},
					{
						label: 'Workers limits',
						href: 'https://developers.cloudflare.com/workers/platform/limits/',
					},
					{
						label: 'Cron Triggers',
						href: 'https://developers.cloudflare.com/workers/configuration/cron-triggers/',
					},
					{
						label: 'Workers secrets',
						href: 'https://developers.cloudflare.com/workers/configuration/secrets/',
					},
					{label: 'RFC 9106: Argon2', href: 'https://www.rfc-editor.org/rfc/rfc9106'},
				]}
			/>
		</>
	)
}
