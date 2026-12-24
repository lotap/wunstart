import {PanelReferences} from '../../doc-links.tsx'
import {InlineCode, PanelHeader, PanelList, PanelRow, PanelSection, Prose} from '../../doc-ui.tsx'
import {EnvironmentTable} from './_environment-table.tsx'

/** One-time and per-checkout setup commands. */
const setupCommands = [
	{
		name: 'bun run app-identity',
		description:
			'Without --name, keeps the current identity and validates env; with --name, synchronizes the app name and description across committed files.',
	},
	{
		name: 'bun run install-deps',
		description: 'One-time per checkout: dependencies, package-manager toolchain, and git hooks.',
	},
	{
		name: 'bun run branch-env',
		description:
			'Provisions the branch database, ports, and .env.local, then migrates and validates. Re-run after a branch switch or a dropped database.',
	},
	{
		name: 'bun run validate-setup',
		description:
			'Standalone health check for env shape, wasm kernel, route tree, dependencies, Docker, identity, ports, Postgres, Mailpit, and first-run migrations/users; warnings are not failures.',
	},
	{
		name: 'bun run validate-required-env',
		description: 'Env-shape check alone for .env.development overlaid by .env.local.',
	},
]

/** Gates that must pass before a change is done. */
const checks = [
	{
		name: 'bun run check',
		description:
			'The full fail-fast gate: fmt:check → lint:check → lint:tailwind → tsc --noEmit → check:cookies → check:tokens → db:check.',
	},
	{
		name: 'bun run fmt',
		description:
			'Formats alchemy.run.ts, src/, and tools/ with oxfmt. Import and Tailwind order are automatic. Root and .agents/ Markdown are formatted by hand.',
	},
	{
		name: 'bun run lint:check',
		description:
			'Runs oxlint with --deny-warnings: wunstart, wunshot, anti-slop, and React Doctor rules.',
	},
	{
		name: 'bun run lint:tailwind',
		description:
			'Tailwind IntelliSense diagnostics for src/ (skips generated ui/** unless --include-generated); included in check.',
	},
	{
		name: 'bunx tsc --noEmit',
		description:
			'Type gate. noUnusedLocals and noUnusedParameters make dead bindings fail the check.',
	},
	{
		name: 'bun run check:cookies',
		description:
			'Cookie-budget gate for access, refresh, and Anon cookies at maximum metadata caps and key id header bytes; included in check.',
	},
	{
		name: 'bun run check:tokens',
		description:
			'Token-secret ring parsing, access/refresh pair binding, per-purpose config, and grace-token round-trip gate; included in check.',
	},
	{
		name: 'bun run db:check',
		description: 'Drizzle migration and snapshot consistency; included in check.',
	},
	{
		name: 'bun run test:lint',
		description:
			'Runs the custom linter rule tests with Node. bun --bun breaks the RuleTester. Run it when you edit a rule; not part of check.',
	},
]

/** Automated setup that is easy to miss. */
const toolchainNotes = [
	{
		name: 'prepare',
		description:
			'Installs the repo’s git hooks and patches the installed TypeScript and oxlint copies for Effect. The +effect-tsgo suffix in bunx tsc --version confirms the patch.',
	},
	{
		name: 'pre-commit',
		description:
			'Blocks a crates/ change that reaches a commit without the rebuilt wasm kernel alongside it.',
	},
	{
		name: 'predev',
		description:
			'Reinstalls dependencies before a dev server starts, so a branch switch or a pull repairs itself.',
	},
	{
		name: 'Effect diagnostics',
		description:
			'tsc and lint:check share most Effect checks. Some findings appear in both on purpose; tsc covers 43 checks the linter cannot. Only errors fail tsc.',
	},
]

export function ConfigurationPanel() {
	return (
		<>
			<PanelHeader
				title="Configuration"
				description="Env files, setup commands, and the project’s environment variables."
			/>

			<PanelSection id="environment-files" title="Environment files">
				<Prose>
					For the dev server and db scripts, file values win over exported shell variables. The
					exceptions are the VPS cron jobs — <InlineCode>archive-old-activities</InlineCode>,{' '}
					<InlineCode>purge-auth-attempts</InlineCode>,{' '}
					<InlineCode>purge-restore-grants</InlineCode>,{' '}
					<InlineCode>scrub-expired-recovery-anchors</InlineCode>, and{' '}
					<InlineCode>archive-expired-email-verifications</InlineCode> — which read an exported{' '}
					<InlineCode>DATABASE_URL</InlineCode> first because production has no files. Alchemy{' '}
					<InlineCode>plan</InlineCode> and <InlineCode>deploy</InlineCode> instead resolve deploy
					values through Varlock: <InlineCode>.env.schema</InlineCode> plus whichever optional
					production layers exist, in precedence order — <InlineCode>.env.production</InlineCode>,{' '}
					<InlineCode>.env.production.local</InlineCode>, and <InlineCode>.env.provider</InlineCode>
					. Varlock never loads <InlineCode>.env.local</InlineCode> or{' '}
					<InlineCode>.env.development</InlineCode> for deploy values; exported shell values still
					win for CI.
				</Prose>
				<dl className="grid gap-4 md:grid-cols-3">
					<div className="flex flex-col gap-2 rounded-xl border p-5">
						<dt>
							<code className="font-mono text-sm text-foreground">.env.schema</code>
						</dt>
						<dd className="text-base leading-relaxed text-muted-foreground">
							Committed Varlock declaration for Alchemy <InlineCode>plan</InlineCode>/
							<InlineCode>deploy</InlineCode>: names, requiredness, simple types, sensitivity, and
							descriptions. Provider bootstrap credentials add their own declarations when you
							upgrade.
						</dd>
					</div>
					<div className="flex flex-col gap-2 rounded-xl border p-5">
						<dt>
							<code className="font-mono text-sm text-foreground">.env.production</code>
						</dt>
						<dd className="text-base leading-relaxed text-muted-foreground">
							Optional tracked production values that are not sensitive, such as{' '}
							<InlineCode>EMAIL_FROM</InlineCode>, transport slots, or domain flags. Later layers
							override it.
						</dd>
					</div>
					<div className="flex flex-col gap-2 rounded-xl border p-5">
						<dt>
							<code className="font-mono text-sm text-foreground">.env.production.local</code>
						</dt>
						<dd className="text-base leading-relaxed text-muted-foreground">
							Gitignored default production secrets written by{' '}
							<InlineCode>generate-secrets</InlineCode> as Varlock local-encrypted{' '}
							<InlineCode>varlock(&quot;local:…&quot;)</InlineCode> values. Device-bound; may also
							hold bootstrap credentials when a provider layer is active.
						</dd>
					</div>
					<div className="flex flex-col gap-2 rounded-xl border p-5">
						<dt>
							<code className="font-mono text-sm text-foreground">.env.provider</code>
						</dt>
						<dd className="text-base leading-relaxed text-muted-foreground">
							Optional tracked upgrade layer: Varlock plugin setup and provider references.
							Overrides matching keys from the local layer;{' '}
							<InlineCode>generate-secrets</InlineCode> requires all five managed keys assigned and
							verifies provider writes resolve back through the layer.
						</dd>
					</div>
					<div className="flex flex-col gap-2 rounded-xl border p-5">
						<dt>
							<code className="font-mono text-sm text-foreground">.env.development</code>
						</dt>
						<dd className="text-base leading-relaxed text-muted-foreground">
							Committed defaults shared by every checkout: <InlineCode>DATABASE_URL</InlineCode>,
							the four dummy JSON token secret rings, and the dummy{' '}
							<InlineCode>HASHER_SHARD_SECRET</InlineCode>.
						</dd>
					</div>
					<div className="flex flex-col gap-2 rounded-xl border p-5">
						<dt>
							<code className="font-mono text-sm text-foreground">.env.local</code>
						</dt>
						<dd className="text-base leading-relaxed text-muted-foreground">
							Gitignored per-checkout values written by <InlineCode>branch-env</InlineCode> — the
							connection URL, mail URL, dev ports, the dev cookie suffix, and the Alchemy stage. Add
							your own overrides here; re-running <InlineCode>branch-env</InlineCode> keeps them.
							Delete the file and re-run it to regenerate the managed keys.
						</dd>
					</div>
				</dl>
			</PanelSection>

			<PanelSection id="environment-variables" title="Environment variables">
				<Prose>
					The variables whose meaning is not obvious; the committed env files are the source of
					truth. Workers bindings follow the resource that owns them:{' '}
					<InlineCode>src/infra/hyperdrive.ts</InlineCode> creates the{' '}
					<InlineCode>HYPERDRIVE</InlineCode> connection that{' '}
					<InlineCode>src/infra/website.ts</InlineCode> passes to the Worker;{' '}
					<InlineCode>src/infra/email.ts</InlineCode> returns the <InlineCode>EMAIL</InlineCode>{' '}
					binding and provider env; <InlineCode>AUTH_HASHER</InlineCode> is bound in{' '}
					<InlineCode>src/infra/website.ts</InlineCode>.
				</Prose>
				<EnvironmentTable />
			</PanelSection>

			<PanelSection id="setup-commands" title="Setup commands">
				<PanelList>
					{setupCommands.map((command) => (
						<PanelRow key={command.name} label={command.name}>
							{command.description}
						</PanelRow>
					))}
				</PanelList>

				<Prose>
					Commands use Bun. Under npm, put <InlineCode>--</InlineCode> before script flags (
					<InlineCode>npm run branch-env -- --yes</InlineCode>); Bun, Nub, pnpm, yarn, and aube
					forward arguments directly. Switch managers with{' '}
					<InlineCode>bun run install-deps --pm &lt;manager&gt;</InlineCode>.
				</Prose>
			</PanelSection>

			<PanelSection id="checks" title="Checks">
				<Prose>
					There is no product test suite yet. <InlineCode>bun run check</InlineCode> is the gate;
					the individual checks below are the same steps, and a few extra verification commands run
					separately. Run the gate before you call a code change done.
				</Prose>
				<PanelList>
					{checks.map((check) => (
						<PanelRow key={check.name} label={check.name}>
							{check.description}
						</PanelRow>
					))}
				</PanelList>

				<Prose>
					<InlineCode>bun run validate-setup</InlineCode> is the standalone health check; warnings
					are not failures.
				</Prose>
			</PanelSection>

			<PanelSection id="toolchain" title="Toolchain">
				<Prose>Some setup is automatic. These are the moving parts that can surprise you.</Prose>
				<PanelList>
					{toolchainNotes.map((note) => (
						<PanelRow key={note.name} label={note.name}>
							{note.description}
						</PanelRow>
					))}
				</PanelList>
			</PanelSection>

			<PanelReferences
				links={[
					{label: 'Vite env and modes', href: 'https://vite.dev/guide/env-and-mode'},
					{
						label: 'Alchemy getting started',
						href: 'https://alchemy.run/getting-started/',
					},
				]}
			/>
		</>
	)
}
