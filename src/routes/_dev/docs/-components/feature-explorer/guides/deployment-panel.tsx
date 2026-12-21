import {ExternalDocLink} from '#/components/global/external-doc-link.tsx'
import {Tabs, TabsContent, TabsList, TabsTrigger} from '#/components/ui/tabs.tsx'

import {CodeBlock} from '../../code-block.tsx'
import {PanelLink, PanelReferences} from '../../doc-links.tsx'
import {
	DocNote,
	InlineCode,
	PanelHeader,
	PanelList,
	PanelRow,
	PanelSection,
	PanelSubheading,
	Prose,
	StepList,
} from '../../doc-ui.tsx'

const profileCommands = `bun run alchemy profile edit --add Cloudflare
bun run alchemy profile edit --add Planetscale`

const checkoutCommands = `bun run app-identity <name>
bun run install-deps
bun run branch-env --yes`

const cloudflareEmailEnv = `export EMAIL_TRANSPORT_PRIMARY='sendemail'
export EMAIL_FROM='noreply@example.com'`

const brevoEmailEnv = `export EMAIL_TRANSPORT_PRIMARY='brevo'
export BREVO_API_KEY='…'
export EMAIL_FROM='noreply@example.com'`

const bootstrapCommand = 'bun run alchemy state bootstrap --backend cloudflare'

const secretSetupCommands = `bun run generate-secrets --out .env.production.local
set -a; . .env.production.local; set +a`

const planCommand = 'bun run alchemy plan --stage prod'

const firstDeployCommand = 'PROD_DOMAIN_LIVE=false bun run alchemy deploy --stage prod'

const domainCommands = `export PROD_DOMAIN='app.example.com'
export PROD_DOMAIN_LIVE=true
bun run alchemy deploy --stage prod`

const breakGlassCommand = `PROD_MIGRATE_CONFIRM=1 DATABASE_URL='postgres://…' bun run db:migrate:prod`

function EmailProviderTabs() {
	return (
		<Tabs defaultValue="cloudflare" className="gap-3">
			<TabsList aria-label="Built-in email transports">
				<TabsTrigger value="cloudflare">Cloudflare</TabsTrigger>
				<TabsTrigger value="brevo">Brevo</TabsTrigger>
			</TabsList>
			<TabsContent value="cloudflare" className="flex flex-col gap-3">
				<StepList
					steps={[
						{
							id: 'onboard',
							content: (
								<>
									Add the production domain to{' '}
									<ExternalDocLink href="https://developers.cloudflare.com/email-service/configuration/domains/">
										Cloudflare Email Sending
									</ExternalDocLink>{' '}
									and complete SPF, DKIM, and DMARC.
								</>
							),
						},
						{
							id: 'env',
							content: (
								<>
									Export the provider and a verified sender:
									<div className="mt-3">
										<CodeBlock code={cloudflareEmailEnv} label="Cloudflare Email Sending" />
									</div>
								</>
							),
						},
					]}
				/>
			</TabsContent>
			<TabsContent value="brevo" className="flex flex-col gap-3">
				<StepList
					steps={[
						{
							id: 'account',
							content: (
								<>
									Create a{' '}
									<ExternalDocLink href="https://app.brevo.com/account/register">
										Brevo
									</ExternalDocLink>{' '}
									account.
								</>
							),
						},
						{
							id: 'verify',
							content: (
								<>
									Verify the{' '}
									<ExternalDocLink href="https://help.brevo.com/hc/en-us/articles/208836149-Create-a-new-sender-From-name-and-From-email">
										sender address
									</ExternalDocLink>{' '}
									or{' '}
									<ExternalDocLink href="https://help.brevo.com/hc/en-us/articles/12163873383186-Authenticate-your-domain-with-Brevo-Brevo-code-DKIM-DMARC">
										authenticate the sending domain
									</ExternalDocLink>
									.
								</>
							),
						},
						{
							id: 'env',
							content: (
								<>
									Create an{' '}
									<ExternalDocLink href="https://app.brevo.com/settings/keys/api">
										API key
									</ExternalDocLink>{' '}
									and export the provider, key, and sender:
									<div className="mt-3">
										<CodeBlock code={brevoEmailEnv} label="Brevo" />
									</div>
								</>
							),
						},
					]}
				/>
			</TabsContent>
		</Tabs>
	)
}

function DomainProviderTabs() {
	return (
		<Tabs defaultValue="cloudflare" className="gap-3">
			<TabsList aria-label="Domain registrar">
				<TabsTrigger value="cloudflare">Cloudflare</TabsTrigger>
				<TabsTrigger value="external">External registrar</TabsTrigger>
			</TabsList>
			<TabsContent value="cloudflare" className="flex flex-col gap-3">
				<StepList
					steps={[
						{
							id: 'register',
							content: (
								<>
									Use{' '}
									<ExternalDocLink href="https://developers.cloudflare.com/registrar/get-started/register-domain/">
										Cloudflare Registrar
									</ExternalDocLink>{' '}
									to register or transfer the domain in this account.
								</>
							),
						},
						{
							id: 'active',
							content: <>Wait for the zone to become active. There is no nameserver step.</>,
						},
					]}
				/>
			</TabsContent>
			<TabsContent value="external" className="flex flex-col gap-3">
				<StepList
					steps={[
						{
							id: 'zone',
							content: (
								<>
									<ExternalDocLink href="https://developers.cloudflare.com/fundamentals/manage-domains/add-site/">
										Add the domain as a zone
									</ExternalDocLink>{' '}
									in the Cloudflare account.
								</>
							),
						},
						{
							id: 'nameservers',
							content: (
								<>
									Replace the registrar’s{' '}
									<ExternalDocLink href="https://developers.cloudflare.com/dns/zone-setups/full-setup/setup/">
										nameservers
									</ExternalDocLink>{' '}
									with the pair Cloudflare assigns.
								</>
							),
						},
						{
							id: 'active',
							content: <>Wait for the zone to become active.</>,
						},
					]}
				/>
			</TabsContent>
		</Tabs>
	)
}

function HostingProviderTabs() {
	return (
		<Tabs defaultValue="cloudflare" className="gap-3">
			<TabsList aria-label="Hosting provider">
				<TabsTrigger value="cloudflare">Cloudflare</TabsTrigger>
			</TabsList>
			<TabsContent value="cloudflare" className="flex flex-col gap-4">
				<StepList
					steps={[
						{
							id: 'account',
							content: (
								<>
									Create a{' '}
									<ExternalDocLink href="https://dash.cloudflare.com/sign-up">
										Cloudflare
									</ExternalDocLink>{' '}
									account.
								</>
							),
						},
						{
							id: 'plan',
							content: (
								<>
									Upgrade to{' '}
									<ExternalDocLink href="https://developers.cloudflare.com/workers/platform/pricing/">
										Workers Paid
									</ExternalDocLink>{' '}
									if you will send through Cloudflare Email Sending.
								</>
							),
						},
					]}
				/>
				<DocNote title="The deploy creates these resources">
					Do not create the Worker, Durable Object, cron, or Hyperdrive by hand. The deploy creates
					them.
				</DocNote>
			</TabsContent>
		</Tabs>
	)
}

function DatabaseProviderTabs() {
	return (
		<Tabs defaultValue="planetscale" className="gap-3">
			<TabsList aria-label="Database provider">
				<TabsTrigger value="planetscale">PlanetScale</TabsTrigger>
			</TabsList>
			<TabsContent value="planetscale" className="flex flex-col gap-4">
				<StepList
					steps={[
						{
							id: 'account',
							content: (
								<>
									Create a{' '}
									<ExternalDocLink href="https://app.planetscale.com/signup">
										PlanetScale
									</ExternalDocLink>{' '}
									account and organization.
								</>
							),
						},
						{
							id: 'hyperdrive',
							content: (
								<>
									Leave{' '}
									<ExternalDocLink href="https://developers.cloudflare.com/hyperdrive/">
										Hyperdrive
									</ExternalDocLink>{' '}
									on—it is the connection layer between the Worker and Postgres—or set{' '}
									<InlineCode>HYPERDRIVE_ENABLED=false</InlineCode> to bind the app role’s direct
									URL. The database and role are created either way.
								</>
							),
						},
					]}
				/>
				<DocNote title="The deploy creates the database">
					Do not create a database or role by hand. The deploy creates and migrates them.
				</DocNote>
			</TabsContent>
		</Tabs>
	)
}

function ServicesStep() {
	return (
		<PanelSection id="deploy-services" title="1. Choose your services">
			<PanelSubheading>Hosting</PanelSubheading>
			<Prose>Hosting runs the app and serves it to users. Cloudflare is the default host.</Prose>
			<HostingProviderTabs />

			<PanelSubheading>Domain name registrar</PanelSubheading>
			<Prose>The domain is the address visitors use to reach the app. Any registrar works.</Prose>
			<DomainProviderTabs />

			<PanelSubheading>Email</PanelSubheading>
			<Prose>
				Email sends sign-in codes and account notifications. Any provider can be supported; the tabs
				show the built-in transports. Verify the sender with your provider.
			</Prose>
			<EmailProviderTabs />
			<Prose>
				Cloudflare Email Sending and Brevo are the built-in transports, not a limit. To add another
				provider, see <PanelLink panel="email">Email</PanelLink>.
			</Prose>

			<PanelSubheading>Database</PanelSubheading>
			<Prose>
				The database stores user accounts, sessions, and app data. PlanetScale is the default
				database.
			</Prose>
			<DatabaseProviderTabs />
		</PanelSection>
	)
}

function CheckoutStep() {
	return (
		<PanelSection id="deploy-checkout" title="2. Set up the checkout">
			<Prose>
				Rename and provision the checkout before connecting the providers. The stack rejects the
				template name on a deployed stage. Use Bun, or Node 22.22.3+ (24.11.1+, 25.1+) for the CLI
				fallback.
			</Prose>
			<CodeBlock code={checkoutCommands} label="Prepare the checkout" />
			<PanelSubheading>Connect the accounts to Alchemy</PanelSubheading>
			<Prose>
				Alchemy keeps provider credentials in a local profile, not in the app. Add both accounts
				once:
			</Prose>
			<CodeBlock code={profileCommands} label="Alchemy profiles" />
			<Prose>
				The profile holds provider authentication only, never app secrets, and stays on this
				machine.
			</Prose>
		</PanelSection>
	)
}

function SetupSteps() {
	return (
		<>
			<PanelSection id="deploy-state" title="3. Create the deployment state store">
				<Prose>
					Alchemy tracks every resource it creates in a state store. The next deploy reads that
					record and updates the same Worker, database, and domain instead of creating duplicates.
					Production keeps the record in your Cloudflare account; create it once:
				</Prose>
				<CodeBlock code={bootstrapCommand} label="State store" />
				<DocNote title="One store per account">
					The store is the account-level <InlineCode>alchemy-state-store</InlineCode> Worker. Rows
					are keyed by stack and stage; renaming the app or creating throwaway stacks reuses it.
				</DocNote>
			</PanelSection>

			<PanelSection id="deploy-secrets" title="4. Create production secrets">
				<Prose>
					Production signs sessions and Anon identities with fresh keys and keys pre-auth hasher
					shard names with a separate HMAC secret; the development secrets are never reused. The
					four token variables are versioned JSON key rings with a <InlineCode>current</InlineCode>{' '}
					signing key and a <InlineCode>previous</InlineCode> verification list;{' '}
					<InlineCode>HASHER_SHARD_SECRET</InlineCode> is a single random key. Generate and source
					fresh secrets:
				</Prose>
				<CodeBlock code={secretSetupCommands} label="Generate and source production secrets" />
				<Prose>
					The generator writes a gitignored file with mode 600, refuses a tracked path or an
					existing file without <InlineCode>--force</InlineCode>, and prints the path and follow-up
					commands, never the values. Rotate token rings with{' '}
					<InlineCode>generate-secrets --rotate --out .env.production.local</InlineCode>, which
					moves each current key id into <InlineCode>previous</InlineCode> and adds a fresh current;
					rotate the hasher shard secret with{' '}
					<InlineCode>generate-secrets --rotate-hasher --out .env.production.local</InlineCode>,
					which also adds it to a pre-existing file; retire old key ids only after their tokens
					expire (see “Rotate a token secret” below).
				</Prose>
				<Prose>
					<InlineCode>bun run alchemy plan</InlineCode> and <InlineCode>deploy</InlineCode> validate
					exported values through Varlock against <InlineCode>.env.schema</InlineCode> before
					Alchemy starts. The schema declares each variable’s name, presence, simple type, and
					sensitivity and loads only itself: <InlineCode>.env.local</InlineCode> and{' '}
					<InlineCode>.env.development</InlineCode> are not read, so production values must be
					exported and required ones fail fast. Token-ring, hasher-secret, email-selection, and
					secret-distinctness checks still run in the app.
				</Prose>
			</PanelSection>
		</>
	)
}

function DeploySteps() {
	return (
		<>
			<PanelSection id="deploy-first" title="5. Deploy a temporary URL">
				<Prose>
					The first deploy creates the hosting resources, database, and supporting services, then
					gives you a <InlineCode>workers.dev</InlineCode> URL. Test there before attaching the
					domain.
				</Prose>
				<StepList
					steps={[
						{
							id: 'plan',
							content: (
								<>
									Run the plan; it is read-only:
									<div className="mt-3">
										<CodeBlock code={planCommand} label="Plan the prod stage" />
									</div>
								</>
							),
						},
						{
							id: 'deploy',
							content: (
								<>
									Deploy with the domain flag off:
									<div className="mt-3">
										<CodeBlock code={firstDeployCommand} label="First deploy" />
									</div>
								</>
							),
						},
					]}
				/>
				<DocNote variant="warning" title="Deploy through the wrapper">
					Always run <InlineCode>plan</InlineCode> and <InlineCode>deploy</InlineCode> through{' '}
					<InlineCode>bun run alchemy</InlineCode>. The wrapper validates exported values through
					Varlock against <InlineCode>.env.schema</InlineCode> (which loads only itself, never{' '}
					<InlineCode>.env.local</InlineCode>) and starts Alchemy under{' '}
					<InlineCode>--no-env-file</InlineCode>, so an env file cannot hide a missing export.
				</DocNote>
				<Prose>
					If <InlineCode>APP_URL</InlineCode> is empty after the deploy, deploy once more before
					testing.
				</Prose>
			</PanelSection>

			<PanelSection id="deploy-test" title="6. Test the temporary URL">
				<Prose>
					Open the deployed{' '}
					<ExternalDocLink href="https://developers.cloudflare.com/workers/configuration/routing/workers-dev/">
						workers.dev
					</ExternalDocLink>{' '}
					URL and complete these checks:
				</Prose>
				<StepList
					steps={[
						{
							id: 'sign-up',
							content: (
								<>
									Request a passcode and complete one sign-up; confirm the email arrives and the
									code verifies.
								</>
							),
						},
						{
							id: 'session',
							content: (
								<>
									Sign out and back in; the signed-out header and drawer should render the links and
									repo action.
								</>
							),
						},
						{
							id: 'links',
							content: (
								<>
									The wordmark and account email use the <InlineCode>workers.dev</InlineCode> URL,
									not localhost.
								</>
							),
						},
						{
							id: 'headers',
							content: (
								<>
									Every Start response carries <InlineCode>X-Content-Type-Options</InlineCode>,{' '}
									<InlineCode>Referrer-Policy</InlineCode>, and{' '}
									<InlineCode>X-Frame-Options</InlineCode>; documents add{' '}
									<InlineCode>Cache-Control: no-store</InlineCode>,{' '}
									<InlineCode>Vary: Cookie</InlineCode>, and the nonce-based CSP; server functions
									get a restrictive CSP. Static assets get their baseline headers from{' '}
									<InlineCode>public/_headers</InlineCode>.
								</>
							),
						},
					]}
				/>
				<DocNote variant="warning" title="Close the temporary entry point">
					While <InlineCode>PROD_DOMAIN_LIVE=false</InlineCode>,{' '}
					<InlineCode>workers.dev</InlineCode> is a second public entry point to the same Worker,
					data, and secrets. Finish the domain attach before inviting users; the stack logs a
					warning on every plan and deploy while the flag is false.
				</DocNote>
			</PanelSection>

			<PanelSection id="deploy-attach" title="7. Attach the production domain">
				<StepList
					steps={[
						{
							id: 'hostname',
							content: (
								<>
									Set the hostname and live flag, then deploy:
									<div className="mt-3">
										<CodeBlock code={domainCommands} label="Attach the production domain" />
									</div>
									The stack rejects a placeholder or malformed <InlineCode>PROD_DOMAIN</InlineCode>{' '}
									when the flag is true, and the zone must be active.
								</>
							),
						},
						{
							id: 'https',
							content: (
								<>
									Enable the zone’s{' '}
									<ExternalDocLink href="https://developers.cloudflare.com/ssl/edge-certificates/additional-options/always-use-https/">
										Always Use HTTPS
									</ExternalDocLink>{' '}
									setting. The Worker also sends one-year HSTS with includeSubDomains on HTTPS and
									redirects HTTP before the app runs.
								</>
							),
						},
						{
							id: 'origin',
							content: (
								<>
									Keep the Worker reachable only through Cloudflare. A proxy must set{' '}
									<ExternalDocLink href="https://developers.cloudflare.com/fundamentals/reference/http-request-headers/">
										cf-connecting-ip
									</ExternalDocLink>
									; a direct origin bypasses the limiter and ban key.
								</>
							),
						},
					]}
				/>
				<Prose>
					Policy detail: <PanelLink panel="middleware">Middleware &amp; identity</PanelLink>.
				</Prose>
			</PanelSection>

			<PanelSection id="deploy-verify" title="8. Verify the live app">
				<StepList
					steps={[
						{
							id: 'https',
							content: <>Load the domain over HTTPS.</>,
						},
						{
							id: 'links',
							content: (
								<>
									Check the wordmark and account email use the domain, not{' '}
									<InlineCode>workers.dev</InlineCode>.
								</>
							),
						},
						{
							id: 'headers',
							content: (
								<>
									Cookies are host-only (<InlineCode>__Host-Http-</InlineCode>) and responses carry
									the security headers.
								</>
							),
						},
					]}
				/>
				<DocNote variant="warning" title="Cookie-domain guard">
					Vite loads <InlineCode>.env.local</InlineCode> during production builds too. Setting{' '}
					<InlineCode>VITE_COOKIE_DOMAIN</InlineCode> would inline the value into the Worker and
					switch cookies to <InlineCode>__Http-</InlineCode> subdomain sharing; the production build
					guard fails instead. Production stays host-only until the access JWE binds the session.
				</DocNote>
			</PanelSection>
		</>
	)
}

function OperationsSection() {
	return (
		<PanelSection id="deploy-operations" title="After the first deploy">
			<PanelSubheading>Rotate a token secret</PanelSubheading>
			<StepList
				steps={[
					{
						id: 'rotate',
						content: (
							<>
								Stage a rotation with{' '}
								<InlineCode>
									bun run generate-secrets --rotate --out .env.production.local
								</InlineCode>
								, source the file, and deploy. Each current key id moves into{' '}
								<InlineCode>previous</InlineCode> and a fresh current key id signs new tokens;
								existing tokens keep verifying during the overlap.
							</>
						),
					},
					{
						id: 'retire',
						content: (
							<>
								Once every token signed with an old key id has expired, remove it with{' '}
								<InlineCode>
									bun run generate-secrets --retire &lt;kid&gt; --out .env.production.local
								</InlineCode>
								, source the file, and deploy. Keys have no runtime TTL, so a previous entry stays
								active until this explicit removal.
							</>
						),
					},
					{
						id: 'targeted',
						content: (
							<>
								<InlineCode>--rotate</InlineCode> rotates all four token rings together and fresh{' '}
								<InlineCode>--force</InlineCode> generation replaces them without overlap;{' '}
								<InlineCode>--rotate-hasher</InlineCode> rotates only{' '}
								<InlineCode>HASHER_SHARD_SECRET</InlineCode>. To rotate only one token purpose, edit
								only that ring in the generated file; <InlineCode>--retire &lt;kid&gt;</InlineCode>{' '}
								then removes the old key id from every ring that lists it in{' '}
								<InlineCode>previous</InlineCode> and leaves rings where it is still{' '}
								<InlineCode>current</InlineCode>. A payload shape or derivation change must retire
								the old key id in the same deploy so stale tokens fail as weight-0 unknown-key-id
								instead of charged invalid tokens.
							</>
						),
					},
				]}
			/>

			<PanelSubheading>Rotate the hasher shard secret</PanelSubheading>
			<Prose>
				<InlineCode>
					bun run generate-secrets --rotate-hasher --out .env.production.local
				</InlineCode>{' '}
				replaces the single <InlineCode>HASHER_SHARD_SECRET</InlineCode> and adds it to a
				pre-existing file. Source the file and deploy; pre-auth AuthHasher shards remap immediately,
				which is safe because the Durable Object has no durable state.
			</Prose>

			<PanelSubheading>Contain a leaked secret</PanelSubheading>
			<Prose>A leaked token secret is contained, not rotated in place:</Prose>
			<StepList
				steps={[
					{
						id: 'contain',
						content: (
							<>
								Set a fresh <InlineCode>current</InlineCode> key id for the affected ring and drop
								the exposed key id from the ring entirely in the same deploy; rotate only the rings
								that could have been exposed. <InlineCode>--rotate</InlineCode> keeps the old
								current in <InlineCode>previous</InlineCode> and rotates all four together, so edit
								only the affected ring in the generated file for targeted containment.
							</>
						),
					},
					{
						id: 'sessions',
						content: (
							<>
								End sessions by rotating <InlineCode>ACCESS_TOKEN_SECRETS</InlineCode>,{' '}
								<InlineCode>REFRESH_TOKEN_SECRETS</InlineCode>, and{' '}
								<InlineCode>REFRESH_GRACE_TOKEN_SECRETS</InlineCode> together and retiring their old
								key ids in the same deploy. Retiring only the access key id forces a refresh;
								retiring only the refresh key id leaves current access tokens valid until they
								expire.
							</>
						),
					},
					{
						id: 'hasher-secret',
						content: (
							<>
								The hasher shard secret is a single key with no verification window: replace{' '}
								<InlineCode>HASHER_SHARD_SECRET</InlineCode> with{' '}
								<InlineCode>
									generate-secrets --rotate-hasher --out .env.production.local
								</InlineCode>
								, source the file, and deploy. Pre-auth shards remap; tokens are unaffected.
							</>
						),
					},
					{
						id: 'audit',
						content: (
							<>
								Query <InlineCode>activities</InlineCode> (and its archive if the window predates
								retention) for the exposure window in the affected database’s PlanetScale console,
								or with <InlineCode>psql</InlineCode> against its direct connection string.{' '}
								<InlineCode>bun run db:studio</InlineCode> loads <InlineCode>.env.local</InlineCode>{' '}
								and cannot reach production. Record the retired kid and date with the environment
								and database.
							</>
						),
					},
				]}
			/>

			<PanelSubheading>Roll back a deploy</PanelSubheading>
			<StepList
				steps={[
					{
						id: 'redeploy',
						content: (
							<>
								Redeploy a prior commit through Alchemy; do not use{' '}
								<InlineCode>wrangler rollback</InlineCode>.
							</>
						),
					},
					{
						id: 'data',
						content: (
							<>Use the provider’s point-in-time restore for data; migrations stay forward-only.</>
						),
					},
					{
						id: 'hasher',
						content: (
							<>
								The <InlineCode>AuthHasher</InlineCode> class export change is one-way, so test it
								on a throwaway stack.
							</>
						),
					},
				]}
			/>

			<PanelSubheading>Recover a migration</PanelSubheading>
			<Prose>
				The database applies committed migrations during deploy. If recovery needs a separate run,
				use <InlineCode>{breakGlassCommand}</InlineCode>. The script rejects loopback URLs and
				prints that Alchemy’s tracker will not record the run.
			</Prose>

			<PanelSubheading>Delete a throwaway stack</PanelSubheading>
			<StepList
				steps={[
					{
						id: 'destroy',
						content: (
							<>
								Run <InlineCode>bun run alchemy destroy --stage &lt;stage&gt;</InlineCode> for a
								throwaway stack.
							</>
						),
					},
					{
						id: 'dns',
						content: <>Delete its DNS records.</>,
					},
					{
						id: 'state',
						content: (
							<>
								Do not run <InlineCode>state teardown</InlineCode> to remove one stack; the state
								store is account-scoped. Production is protected by{' '}
								<InlineCode>RemovalPolicy.protect</InlineCode> and database deletion protection;
								rehearse the destroy guard on a throwaway stack.
							</>
						),
					},
				]}
			/>
		</PanelSection>
	)
}

export function DeploymentPanel() {
	return (
		<>
			<PanelHeader
				title="Deployment"
				description="Follow these steps to take the app from setup to production, in order. The first deploy runs without a domain so you can test it first."
			/>

			<ServicesStep />

			<CheckoutStep />

			<SetupSteps />

			<DeploySteps />

			<OperationsSection />

			<PanelSection id="deploy-troubleshooting" title="Troubleshooting">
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
						per Cloudflare account.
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
					<PanelRow label="deploy env rejected">
						Export every required variable (the four token rings,{' '}
						<InlineCode>HASHER_SHARD_SECRET</InlineCode>, and <InlineCode>EMAIL_FROM</InlineCode>)
						and set <InlineCode>BREVO_API_KEY</InlineCode> when a slot selects Brevo; Varlock
						validates before Alchemy runs.
					</PanelRow>
					<PanelRow label="cookie build guard">
						Remove <InlineCode>VITE_COOKIE_DOMAIN</InlineCode> from every env file. Host-only
						cookies are the default.
					</PanelRow>
					<PanelRow label="headers missing">
						A missing header is an app bug, not an Alchemy setting. Check the app’s security
						middleware and <InlineCode>public/_headers</InlineCode>; they own CSP, framing,{' '}
						<InlineCode>Referrer-Policy</InlineCode>,{' '}
						<InlineCode>Cache-Control: no-store</InlineCode> plus{' '}
						<InlineCode>Vary: Cookie</InlineCode>, HSTS, and the HTTP redirect.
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
						label: 'Cloudflare Email Service',
						href: 'https://developers.cloudflare.com/email-service/',
					},
					{label: 'Cloudflare Registrar', href: 'https://developers.cloudflare.com/registrar/'},
					{
						label: 'Cloudflare Workers pricing',
						href: 'https://developers.cloudflare.com/workers/platform/pricing/',
					},
					{
						label: 'Cloudflare custom domains',
						href: 'https://developers.cloudflare.com/workers/configuration/routing/custom-domains/',
					},
					{
						label: 'Brevo transactional email',
						href: 'https://developers.brevo.com/docs/send-a-transactional-email',
					},
					{label: 'PlanetScale Postgres', href: 'https://planetscale.com/docs/postgres'},
				]}
			/>
		</>
	)
}
