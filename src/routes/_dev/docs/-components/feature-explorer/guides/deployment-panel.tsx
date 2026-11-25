import {CodeBlock} from '../../code-block.tsx'
import {PanelLink, PanelReferences} from '../../doc-links.tsx'
import {
	DocBulletList,
	DocNote,
	InlineCode,
	PanelHeader,
	PanelList,
	PanelRow,
	PanelSection,
	Prose,
} from '../../doc-ui.tsx'

const profileCommands = `bun run alchemy profile edit --add Cloudflare
bun run alchemy profile edit --add Planetscale`

const deployCommands = `bun run alchemy state bootstrap --backend cloudflare
bun run alchemy plan --stage prod
PROD_DOMAIN_LIVE=false bun run alchemy deploy --stage prod`

const domainCommands = `export PROD_DOMAIN='app.example.com'
export PROD_DOMAIN_LIVE=true
bun run alchemy deploy --stage prod`

const secretCommands = `bun run generate-secrets --out .env.production.local
set -a; . .env.production.local; set +a
bun run alchemy deploy --stage prod`

const breakGlassCommand = `PROD_MIGRATE_CONFIRM=1 DATABASE_URL='postgres://…' bun run db:migrate:prod`

export function DeploymentPanel() {
	return (
		<>
			<PanelHeader
				title="Deployment"
				description="Alchemy owns the Worker, managed Postgres, secrets, bindings, the custom domain, cron, and migrations. Wrangler is not in the deploy path."
			/>

			<PanelSection id="deploy-prerequisites" title="Before the first deploy">
				<Prose>
					The checkout must be renamed and provisioned first:{' '}
					<InlineCode>bun run app-identity &lt;name&gt;</InlineCode>,{' '}
					<InlineCode>bun run install-deps</InlineCode>, and{' '}
					<InlineCode>bun run branch-env --yes</InlineCode>. The stack rejects the template name on
					a deployed stage.
				</Prose>
				<DocBulletList>
					<li>Cloudflare account with the zone already created</li>
					<li>PlanetScale account and organization for the managed PostgreSQL database</li>
					<li>Workers Paid for Email Sending to arbitrary recipients</li>
					<li>A domain for production; the registrar cost is separate</li>
					<li>Bun, or Node 22.22.3+ (24.11.1+, 25.1+) for the CLI fallback</li>
				</DocBulletList>
				<Prose>Profiles hold provider authentication only, never app secrets:</Prose>
				<CodeBlock code={profileCommands} label="Alchemy profiles" />
				<Prose>
					The account state store is bootstrapped once in the renamed fork. It is account-scoped,
					not stack-scoped, so later throwaway stacks reuse it. Do not bootstrap the template
					checkout; that creates an orphan <InlineCode>wunstart</InlineCode> store.
				</Prose>
				<CodeBlock code={deployCommands} label="State, plan, first deploy" />
			</PanelSection>

			<PanelSection id="deploy-stages" title="Stages and state">
				<PanelList>
					<PanelRow label="dev_<suffix>">
						Local Postgres via <InlineCode>DATABASE_URL</InlineCode>, Mailpit, local Alchemy state
						under <InlineCode>.alchemy/</InlineCode>, no Cloudflare state or profile. The suffix is{' '}
						<InlineCode>branch-env</InlineCode>’s <InlineCode>VITE_COOKIE_SUFFIX</InlineCode>.
					</PanelRow>
					<PanelRow label="prod">
						PlanetScale <InlineCode>main</InlineCode>, optional cache-disabled Hyperdrive, the
						deployed Worker URL or <InlineCode>PROD_DOMAIN</InlineCode>, and the daily cron.
					</PanelRow>
					<PanelRow label="any other stage">
						Fails closed in the state layer and again in the stack effect. Adding staging or
						previews is a deliberate selector branch plus one resource factory; previews should
						branch a staging database, never production.
					</PanelRow>
				</PanelList>
				<Prose>
					Production state comes from <InlineCode>Cloudflare.state()</InlineCode>; rows are keyed by
					stack and stage. After the one-time bootstrap, <InlineCode>plan</InlineCode> is read-only.
				</Prose>
			</PanelSection>

			<PanelSection id="deploy-database" title="Database and Hyperdrive">
				<Prose>
					<InlineCode>src/infra/db.ts</InlineCode> creates the database on its{' '}
					<InlineCode>main</InlineCode> branch with{' '}
					<InlineCode>deletionProtection: true</InlineCode>, applies committed SQL from{' '}
					<InlineCode>src/db/migrations</InlineCode>, and creates an app role with{' '}
					<InlineCode>pg_read_all_data</InlineCode> + <InlineCode>pg_write_all_data</InlineCode>.
					Migration history is forward-only and tracked in{' '}
					<InlineCode>__alchemy_migrations</InlineCode>; the committed Drizzle v1 layout is read
					directly.
				</Prose>
				<Prose>
					Hyperdrive is enabled by default with{' '}
					<InlineCode>caching: {'{disabled: true}'}</InlineCode>. Auth and security reads must never
					come from cache, and writes do not invalidate it. Set{' '}
					<InlineCode>HYPERDRIVE_ENABLED=false</InlineCode> to skip only the connection; the managed
					database and role still exist and the Website binds{' '}
					<InlineCode>appRole.connectionUrl</InlineCode> as <InlineCode>DATABASE_URL</InlineCode>.
				</Prose>
				<DocNote title="Break-glass migrations">
					The database applies committed migrations during deploy. If recovery needs a separate run,
					use <InlineCode>{breakGlassCommand}</InlineCode>. The script rejects loopback URLs and
					prints that Alchemy’s tracker will not record the run.
				</DocNote>
			</PanelSection>

			<PanelSection id="deploy-email" title="Email">
				<Prose>
					The registry in <InlineCode>src/email/transports/registry.ts</InlineCode> fixes the sender
					chain and three slots. <InlineCode>EMAIL_TRANSPORT_PRIMARY</InlineCode> is required; the
					secondary and tertiary slots are optional. Development defaults to Mailpit; deployed
					stages default to <InlineCode>sendemail</InlineCode>.
				</Prose>
				<Prose>
					To add a provider, edit four places: the transport module, its registry entry, the{' '}
					<InlineCode>senders</InlineCode> map in <InlineCode>src/email/layer.ts</InlineCode>, and{' '}
					<InlineCode>providerEnv</InlineCode> in <InlineCode>src/infra/email.ts</InlineCode>. Then
					select it in a slot and set its declared secret. See{' '}
					<PanelLink panel="email">Email</PanelLink> for the verification flow and template rules.
				</Prose>
				<Prose>
					Cloudflare Email Sending needs the zone and domain onboarding (SPF, DKIM, DMARC). Alchemy
					binds the <InlineCode>EMAIL</InlineCode> capability but does not onboard the domain.
				</Prose>
			</PanelSection>

			<PanelSection id="deploy-secrets" title="Secrets">
				<Prose>
					The generator writes a gitignored file with mode 600 and prints only its path. It refuses
					a tracked path and an existing file without <InlineCode>--force</InlineCode>.
				</Prose>
				<CodeBlock code={secretCommands} label="Generate and source production secrets" />
				<Prose>
					Export the four <InlineCode>*_SECRETS</InlineCode> sets,{' '}
					<InlineCode>EMAIL_FROM</InlineCode>, <InlineCode>PROD_DOMAIN</InlineCode>,{' '}
					<InlineCode>PROD_DOMAIN_LIVE</InlineCode>, and <InlineCode>HYPERDRIVE_ENABLED</InlineCode>{' '}
					in the deploy shell. The four sets need one fresh value per purpose and database; deployed
					stages reject a short, committed-dev, or shared <InlineCode>kid:secret</InlineCode> pair.
					Values and the stage table are in{' '}
					<PanelLink panel="configuration">Configuration</PanelLink>.
				</Prose>
				<Prose>
					Removing a kid from a set invalidates every token it signed.{' '}
					<InlineCode>generate-secrets</InlineCode> replaces all four sets at once, so regenerating
					ends those sessions. A staged rotation that keeps the old kid until its tokens expire is a
					deliberate edit of the generated file.
				</Prose>
				<Prose>A leaked secret is contained, not rotated in place:</Prose>
				<PanelList>
					<PanelRow label="contain">
						Replace the affected set with a new kid and remove the old kid in the same deploy; every
						token it signed fails immediately. Rotate only the sets that could have been exposed.
					</PanelRow>
					<PanelRow label="end sessions">
						Rotate <InlineCode>ACCESS_TOKEN_SECRETS</InlineCode>,{' '}
						<InlineCode>REFRESH_TOKEN_SECRETS</InlineCode>, and{' '}
						<InlineCode>REFRESH_GRACE_TOKEN_SECRETS</InlineCode> together. The access set alone only
						forces a refresh; the refresh set alone leaves current access tokens valid until they
						expire.
					</PanelRow>
					<PanelRow label="audit">
						Query <InlineCode>activities</InlineCode> (and its archive if the window predates
						retention) for the exposure window in the affected database’s PlanetScale console, or
						with <InlineCode>psql</InlineCode> against its direct connection string.{' '}
						<InlineCode>bun run db:studio</InlineCode> loads <InlineCode>.env.local</InlineCode> and
						cannot reach production. Record the retired kid and date with the environment and
						database.
					</PanelRow>
				</PanelList>
				<DocNote variant="warning" title="Deploy through the wrapper">
					<InlineCode>bun run alchemy</InlineCode> starts the CLI with{' '}
					<InlineCode>bun --no-env-file</InlineCode>, so a missing export is not filled from{' '}
					<InlineCode>.env.production</InlineCode> or <InlineCode>.env.local</InlineCode>. Running
					the bin directly lets its Bun child load those files.
				</DocNote>
			</PanelSection>

			<PanelSection id="deploy-domain" title="Domain and deploy sequence">
				<Prose>
					Deploy once without a domain, smoke-test on <InlineCode>workers.dev</InlineCode>, then
					attach the domain:
				</Prose>
				<CodeBlock code={domainCommands} label="Attach the production domain" />
				<DocNote title="Close the smoke-test entry point">
					While <InlineCode>PROD_DOMAIN_LIVE=false</InlineCode>,{' '}
					<InlineCode>workers.dev</InlineCode> is a second public entry point to the same Worker,
					data, and secrets. Treat it as a smoke-test state, not a production state: finish the
					domain attach before inviting users. The stack logs a warning on every plan and deploy
					while the flag is false.
				</DocNote>
				<Prose>
					The stack validates that <InlineCode>PROD_DOMAIN</InlineCode> is a real hostname when{' '}
					<InlineCode>PROD_DOMAIN_LIVE=true</InlineCode>. The zone must already exist. When{' '}
					<InlineCode>PROD_DOMAIN_LIVE=false</InlineCode>, the stack passes{' '}
					<InlineCode>domain: null</InlineCode> and leaves <InlineCode>workers.dev</InlineCode>{' '}
					enabled.
				</Prose>
				<Prose>
					<InlineCode>APP_URL</InlineCode> comes from the Worker’s own URL binding. If the first
					deploy leaves it empty, deploy once more before the smoke test. After the domain is live,
					verify the wordmark and email links use the domain, not{' '}
					<InlineCode>workers.dev</InlineCode>.
				</Prose>
				<Prose>
					Enable the zone’s <InlineCode>Always Use HTTPS</InlineCode> setting. The Worker backstops
					it: every HTTPS response it handles carries{' '}
					<InlineCode>Strict-Transport-Security</InlineCode>, and a production request over HTTP is
					redirected before it runs. The header omits <InlineCode>includeSubDomains</InlineCode>;
					whether sibling subdomains are HTTPS-only stays a zone decision. The redirect keeps the
					request host; the stack publishes only <InlineCode>PROD_DOMAIN</InlineCode> and{' '}
					<InlineCode>workers.dev</InlineCode>, so a wildcard route needs a canonical-host rewrite.
					Policy detail: <PanelLink panel="middleware">Middleware &amp; identity</PanelLink>.
				</Prose>
				<Prose>
					Only <InlineCode>cf-connecting-ip</InlineCode> is trusted; Cloudflare overwrites it. The
					Worker must be reachable only through Cloudflare. A proxy must set that header, and a
					direct origin bypasses the limiter and ban key.
				</Prose>
				<DocNote variant="warning" title="Cookie-domain guard">
					Vite loads <InlineCode>.env.local</InlineCode> during production builds too. Setting{' '}
					<InlineCode>VITE_COOKIE_DOMAIN</InlineCode> would inline the value into the Worker and
					switch cookies to <InlineCode>__Http-</InlineCode> subdomain sharing; the production build
					guard fails instead. Production stays host-only (<InlineCode>__Host-Http-</InlineCode>)
					until the access JWE binds the session.
				</DocNote>
			</PanelSection>

			<PanelSection id="deploy-safety" title="Safety, rollback, and cleanup">
				<PanelList>
					<PanelRow label="protect">
						<InlineCode>RemovalPolicy.protect</InlineCode> covers the production graph and refuses a
						plan that would replace or delete it. <InlineCode>deletionProtection</InlineCode> also
						blocks the database delete. Rehearse the destroy guard on a throwaway stack.
					</PanelRow>
					<PanelRow label="rollback">
						Redeploy a prior commit through Alchemy; do not use{' '}
						<InlineCode>wrangler rollback</InlineCode>. Use the provider’s point-in-time restore for
						data; migrations stay forward-only.
					</PanelRow>
					<PanelRow label="Durable Object">
						The <InlineCode>AuthHasher</InlineCode> class export change is one-way. Test it on a
						throwaway stack; rollback is not trivial.
					</PanelRow>
					<PanelRow label="cleanup">
						Delete throwaway stacks and their DNS records. The state store is account-scoped, so do
						not run <InlineCode>state teardown</InlineCode> to remove one stack.
					</PanelRow>
				</PanelList>
			</PanelSection>

			<PanelSection id="deploy-troubleshooting" title="Common failures">
				<PanelList>
					<PanelRow label="template name">
						<InlineCode>rename the app before deploying</InlineCode> — run{' '}
						<InlineCode>bun run app-identity &lt;name&gt;</InlineCode> before the first deployed
						command.
					</PanelRow>
					<PanelRow label="missing profile">
						Run <InlineCode>bun run alchemy profile edit --add Cloudflare</InlineCode> or{' '}
						<InlineCode>--add Planetscale</InlineCode>.
					</PanelRow>
					<PanelRow label="state store missing">
						Run <InlineCode>bun run alchemy state bootstrap --backend cloudflare</InlineCode> once
						in the renamed fork.
					</PanelRow>
					<PanelRow label="domain rejected">
						Set a real <InlineCode>PROD_DOMAIN</InlineCode> or set{' '}
						<InlineCode>PROD_DOMAIN_LIVE=false</InlineCode>; check the zone exists.
					</PanelRow>
					<PanelRow label="email slot rejected">
						Use a registry transport; <InlineCode>mailpit</InlineCode> is dev-only and must be the
						only selected slot.
					</PanelRow>
					<PanelRow label="provider secret missing">
						Export the secret declared by the selected transport or clear its slot.
					</PanelRow>
					<PanelRow label="cookie build guard">
						Remove <InlineCode>VITE_COOKIE_DOMAIN</InlineCode> from every env file. Host-only
						cookies are the default.
					</PanelRow>
					<PanelRow label="headers missing">
						<InlineCode>securityHeaders</InlineCode> in{' '}
						<InlineCode>src/middleware/security-headers.ts</InlineCode> owns the document policy:
						CSP with the request nonce, <InlineCode>X-Frame-Options: DENY</InlineCode>,{' '}
						<InlineCode>Cache-Control: no-store</InlineCode> plus{' '}
						<InlineCode>Vary: Cookie</InlineCode>. It also sends HSTS on HTTPS and redirects HTTP
						requests. A missing header is an auth-track blocker, not an Alchemy setting.
					</PanelRow>
					<PanelRow label="passcode 429">
						The resend gate and auth attempt allowance are server-owned; wait instead of retrying in
						a loop.
					</PanelRow>
				</PanelList>
			</PanelSection>

			<PanelReferences
				links={[
					{label: 'Alchemy getting started', href: 'https://alchemy.run/getting-started/'},
					{
						label: 'Cloudflare Hyperdrive',
						href: 'https://developers.cloudflare.com/hyperdrive/',
					},
					{
						label: 'Cloudflare Email Sending',
						href: 'https://developers.cloudflare.com/workers/runtime-apis/bindings/send-email/',
					},
					{label: 'PlanetScale Postgres', href: 'https://planetscale.com/docs/postgres'},
				]}
			/>
		</>
	)
}
