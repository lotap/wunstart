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

const cloudflareEmailEnv = `EMAIL_TRANSPORT_PRIMARY=sendemail
EMAIL_FROM=noreply@example.com`

const brevoEmailEnv = `EMAIL_TRANSPORT_PRIMARY=brevo
EMAIL_FROM=noreply@example.com`

const bootstrapCommand = 'bun run alchemy state bootstrap --backend cloudflare'

const localEncryptionCommands = 'bun run generate-secrets --out .env.production.local'

const opInstallCommand = 'bun add -D @varlock/1password-plugin'

const opProviderFile = `# @plugin(@varlock/1password-plugin)
# @initOp(allowAppAuth=true)
# ---
ACCESS_TOKEN_SECRETS=op("op://wunstart-prod/wunstart/ACCESS_TOKEN_SECRETS")
ANON_TOKEN_SECRETS=op("op://wunstart-prod/wunstart/ANON_TOKEN_SECRETS")
REFRESH_TOKEN_SECRETS=op("op://wunstart-prod/wunstart/REFRESH_TOKEN_SECRETS")
REFRESH_GRACE_TOKEN_SECRETS=op("op://wunstart-prod/wunstart/REFRESH_GRACE_TOKEN_SECRETS")
HASHER_SHARD_SECRET=op("op://wunstart-prod/wunstart/HASHER_SHARD_SECRET")`

const infisicalInstallCommand = 'bun add -D @varlock/infisical-plugin'

const infisicalSchemaItems = `# @sensitive @internal
INFISICAL_CLIENT_ID=
# @sensitive @internal
INFISICAL_CLIENT_SECRET=`

const infisicalEncryptCommands = `bunx varlock encrypt --key INFISICAL_CLIENT_ID >> .env.production.local
bunx varlock encrypt --key INFISICAL_CLIENT_SECRET >> .env.production.local`

const infisicalProviderFile = `# @plugin(@varlock/infisical-plugin)
# @initInfisical(
#   projectId=<project-id>,
#   environment=production,
#   clientId=$INFISICAL_CLIENT_ID,
#   clientSecret=$INFISICAL_CLIENT_SECRET,
#   secretPath=/
# )
# ---
ACCESS_TOKEN_SECRETS=infisical()
ANON_TOKEN_SECRETS=infisical()
REFRESH_TOKEN_SECRETS=infisical()
REFRESH_GRACE_TOKEN_SECRETS=infisical()
HASHER_SHARD_SECRET=infisical()`

const dopplerInstallCommand = 'bun add -D @varlock/doppler-plugin'

const dopplerSchemaItem = `# @sensitive @internal
DOPPLER_TOKEN=`

const dopplerEncryptCommand = 'bunx varlock encrypt --key DOPPLER_TOKEN >> .env.production.local'

const dopplerProviderFile = `# @plugin(@varlock/doppler-plugin)
# @initDoppler(
#   project=wunstart,
#   config=production,
#   serviceToken=$DOPPLER_TOKEN
# )
# ---
ACCESS_TOKEN_SECRETS=doppler()
ANON_TOKEN_SECRETS=doppler()
REFRESH_TOKEN_SECRETS=doppler()
REFRESH_GRACE_TOKEN_SECRETS=doppler()
HASHER_SHARD_SECRET=doppler()`

const bitwardenInstallCommand = 'bun add -D @varlock/bitwarden-plugin'

const bitwardenSchemaItem = `# @sensitive @internal
BITWARDEN_ACCESS_TOKEN=`

const bitwardenEncryptCommand =
	'bunx varlock encrypt --key BITWARDEN_ACCESS_TOKEN >> .env.production.local'

const bitwardenProviderFile = `# @plugin(@varlock/bitwarden-plugin)
# @initBitwarden(accessToken=$BITWARDEN_ACCESS_TOKEN)
# ---
ACCESS_TOKEN_SECRETS=bitwarden("<ACCESS_TOKEN_SECRETS_UUID>")
ANON_TOKEN_SECRETS=bitwarden("<ANON_TOKEN_SECRETS_UUID>")
REFRESH_TOKEN_SECRETS=bitwarden("<REFRESH_TOKEN_SECRETS_UUID>")
REFRESH_GRACE_TOKEN_SECRETS=bitwarden("<REFRESH_GRACE_TOKEN_SECRETS_UUID>")
HASHER_SHARD_SECRET=bitwarden("<HASHER_SHARD_SECRET_UUID>")`

const adapterConfig = '{"command": ["node", "scripts/write-provider-secrets.mjs"]}'

const adapterPayload = '{"createIfMissing": true, "values": {"ACCESS_TOKEN_SECRETS": "…"}}'

const revealValueCommand =
	'bunx varlock reveal --path .env.schema --path .env.production.local ACCESS_TOKEN_SECRETS'

const pushProviderCommand = 'bun run generate-secrets --push-provider --out .env.production.local'

const planCommand = 'bun run alchemy plan --stage prod'

const firstDeployCommand = 'PROD_DOMAIN_LIVE=false bun run alchemy deploy --stage prod'

const domainEnv = `PROD_DOMAIN=app.example.com
PROD_DOMAIN_LIVE=true`

const breakGlassCommand = `PROD_MIGRATE_CONFIRM=1 DATABASE_URL='postgres://…' bun run db:migrate:prod`

function SecretProviderTabs() {
	return (
		<Tabs defaultValue="infisical" className="gap-3">
			<TabsList aria-label="Secret provider" className="max-w-full overflow-x-auto">
				<TabsTrigger value="infisical">Infisical</TabsTrigger>
				<TabsTrigger value="doppler">Doppler</TabsTrigger>
				<TabsTrigger value="1password">1Password</TabsTrigger>
				<TabsTrigger value="bitwarden">Bitwarden</TabsTrigger>
			</TabsList>
			<TabsContent value="infisical" className="flex flex-col gap-3">
				<StepList
					steps={[
						{
							id: 'setup',
							content: (
								<>
									Create an Infisical project and production environment containing the five managed
									secrets at <InlineCode>/</InlineCode>; add a{' '}
									<ExternalDocLink href="https://infisical.com/docs/documentation/platform/identities/machine-identities">
										machine identity
									</ExternalDocLink>{' '}
									with Universal Auth and read access to those secrets, then add the Varlock plugin:
									<div className="mt-3">
										<CodeBlock code={infisicalInstallCommand} label="Infisical plugin" />
									</div>
								</>
							),
						},
						{
							id: 'bootstrap',
							content: (
								<>
									Add the bootstrap credential declarations to <InlineCode>.env.schema</InlineCode>,
									then append locally encrypted values to{' '}
									<InlineCode>.env.production.local</InlineCode> (each command prompts for the value
									and writes an encrypted line):
									<div className="mt-3 flex flex-col gap-3">
										<CodeBlock code={infisicalSchemaItems} label=".env.schema" />
										<CodeBlock
											code={infisicalEncryptCommands}
											label="Encrypt Infisical bootstrap credentials"
										/>
									</div>
								</>
							),
						},
						{
							id: 'layer',
							content: (
								<>
									Create <InlineCode>.env.provider</InlineCode>, replacing the project id:
									<div className="mt-3">
										<CodeBlock code={infisicalProviderFile} label=".env.provider" />
									</div>
								</>
							),
						},
					]}
				/>
			</TabsContent>
			<TabsContent value="doppler" className="flex flex-col gap-3">
				<StepList
					steps={[
						{
							id: 'setup',
							content: (
								<>
									Create a Doppler project and production config containing the five managed
									secrets. Generate a service token with read access to that config, then add the
									Varlock plugin:
									<div className="mt-3">
										<CodeBlock code={dopplerInstallCommand} label="Doppler plugin" />
									</div>
								</>
							),
						},
						{
							id: 'bootstrap',
							content: (
								<>
									Add the service token declaration to <InlineCode>.env.schema</InlineCode>, then
									append its locally encrypted value to{' '}
									<InlineCode>.env.production.local</InlineCode>:
									<div className="mt-3 flex flex-col gap-3">
										<CodeBlock code={dopplerSchemaItem} label=".env.schema" />
										<CodeBlock code={dopplerEncryptCommand} label="Encrypt Doppler service token" />
									</div>
								</>
							),
						},
						{
							id: 'layer',
							content: (
								<>
									Create <InlineCode>.env.provider</InlineCode>, replacing the project and config
									names:
									<div className="mt-3">
										<CodeBlock code={dopplerProviderFile} label=".env.provider" />
									</div>
								</>
							),
						},
					]}
				/>
			</TabsContent>
			<TabsContent value="1password" className="flex flex-col gap-3">
				<StepList
					steps={[
						{
							id: 'setup',
							content: (
								<>
									Install the{' '}
									<ExternalDocLink href="https://www.1password.com/docs/cli/get-started/">
										1Password CLI
									</ExternalDocLink>{' '}
									and enable desktop app integration, then add the Varlock plugin:
									<div className="mt-3">
										<CodeBlock code={opInstallCommand} label="1Password plugin" />
									</div>
								</>
							),
						},
						{
							id: 'store',
							content: (
								<>
									Create item <InlineCode>wunstart</InlineCode> in vault{' '}
									<InlineCode>wunstart-prod</InlineCode> with five concealed fields matching the
									managed secret names. A write adapter can fill them during{' '}
									<InlineCode>--push-provider</InlineCode>, or you can enter them with 1Password
									tooling. For CI, create a 1Password service account with read access to that
									vault, add a plain <InlineCode># @sensitive @internal</InlineCode>{' '}
									<InlineCode>OP_TOKEN=</InlineCode> item to <InlineCode>.env.schema</InlineCode>,
									change the provider header to{' '}
									<InlineCode># @initOp(token=$OP_TOKEN, allowAppAuth=true)</InlineCode>, then
									export the service account token as <InlineCode>OP_TOKEN</InlineCode> in the
									runner.
								</>
							),
						},
						{
							id: 'layer',
							content: (
								<>
									Create <InlineCode>.env.provider</InlineCode>, replacing the vault and item names
									in the references:
									<div className="mt-3">
										<CodeBlock code={opProviderFile} label=".env.provider" />
									</div>
								</>
							),
						},
					]}
				/>
			</TabsContent>
			<TabsContent value="bitwarden" className="flex flex-col gap-3">
				<StepList
					steps={[
						{
							id: 'setup',
							content: (
								<>
									Create a Bitwarden Secrets Manager project containing the five managed secrets.
									Create a machine account with read access to the project and copy its access
									token, which is shown once, then add the Varlock plugin:
									<div className="mt-3">
										<CodeBlock code={bitwardenInstallCommand} label="Bitwarden plugin" />
									</div>
								</>
							),
						},
						{
							id: 'bootstrap',
							content: (
								<>
									Add the machine account token declaration to <InlineCode>.env.schema</InlineCode>,
									then append its locally encrypted value to{' '}
									<InlineCode>.env.production.local</InlineCode>:
									<div className="mt-3 flex flex-col gap-3">
										<CodeBlock code={bitwardenSchemaItem} label=".env.schema" />
										<CodeBlock
											code={bitwardenEncryptCommand}
											label="Encrypt Bitwarden access token"
										/>
									</div>
								</>
							),
						},
						{
							id: 'layer',
							content: (
								<>
									Create <InlineCode>.env.provider</InlineCode>, replacing each placeholder with the
									secret’s UUID from Bitwarden:
									<div className="mt-3">
										<CodeBlock code={bitwardenProviderFile} label=".env.provider" />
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
									Add the provider and a verified sender to <InlineCode>.env.production</InlineCode>
									:
									<div className="mt-3">
										<CodeBlock code={cloudflareEmailEnv} label=".env.production" />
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
									</ExternalDocLink>
									, add the provider and sender to <InlineCode>.env.production</InlineCode>, and
									store <InlineCode>BREVO_API_KEY</InlineCode> as a secret with{' '}
									<InlineCode>
										bunx varlock encrypt --key BREVO_API_KEY &gt;&gt; .env.production.local
									</InlineCode>{' '}
									(or in the provider layer):
									<div className="mt-3">
										<CodeBlock code={brevoEmailEnv} label=".env.production" />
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
									URL. The database and its app and read-only Studio roles are created either way.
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
					<InlineCode>HASHER_SHARD_SECRET</InlineCode> is a single random key. Generate fresh
					secrets:
				</Prose>
				<CodeBlock code={localEncryptionCommands} label="Generate encrypted production secrets" />
				<Prose>
					The generator writes a gitignored file with mode 600 containing five Varlock
					local-encrypted values — the four token key rings and{' '}
					<InlineCode>HASHER_SHARD_SECRET</InlineCode> — refuses a tracked path or an existing file
					without <InlineCode>--force</InlineCode> (which replaces the five managed values while
					keeping other lines), and prints the path and follow-up commands, never the values.
					Schema-declared sensitive static plaintext values convert in place with{' '}
					<InlineCode>generate-secrets --encrypt --out .env.production.local</InlineCode>;
					references, resolvers, and already encrypted values stay unchanged. Varlock local
					encryption is device-bound and needs no external account; deploy directly with{' '}
					<InlineCode>bun run alchemy deploy --stage prod</InlineCode> — no{' '}
					<InlineCode>set -a</InlineCode> or sourcing is needed, so any shell (including fish)
					works.
				</Prose>
				<Prose>
					Rotate token rings with{' '}
					<InlineCode>generate-secrets --rotate --out .env.production.local</InlineCode>, which
					moves each current key id into <InlineCode>previous</InlineCode> and adds a fresh current;
					rotate the hasher shard secret with{' '}
					<InlineCode>generate-secrets --rotate-hasher --out .env.production.local</InlineCode>,
					which also adds it to a pre-existing file; retire old key ids only after their tokens
					expire (see “Rotate a token secret” below). The generator reads and rewrites the encrypted
					file directly. Other production secrets follow the same path, for example{' '}
					<InlineCode>
						bunx varlock encrypt --key BREVO_API_KEY &gt;&gt; .env.production.local
					</InlineCode>
					.
				</Prose>
				<Prose>
					<InlineCode>bun run alchemy plan</InlineCode> and <InlineCode>deploy</InlineCode> resolve
					and validate deploy values through Varlock. <InlineCode>.env.schema</InlineCode> declares
					each variable’s name, presence, simple type, and sensitivity; Varlock layers whichever
					production files exist, in precedence order: <InlineCode>.env.production</InlineCode>{' '}
					(tracked non-secrets), <InlineCode>.env.production.local</InlineCode> (the gitignored
					encrypted file, or provider bootstrap credentials), and{' '}
					<InlineCode>.env.provider</InlineCode> (tracked provider references). Exported shell
					values still win for CI. Varlock never loads <InlineCode>.env.local</InlineCode> or{' '}
					<InlineCode>.env.development</InlineCode> for deploy values, though a Vite production
					build can still read <InlineCode>.env.local</InlineCode> (see the cookie-domain guard
					below); token-ring, hasher-secret, email-selection, and secret-distinctness checks still
					run in the app.
				</Prose>
				<Prose>
					<InlineCode>plan</InlineCode> and <InlineCode>deploy</InlineCode> reject plaintext
					assignments to any <InlineCode>@sensitive</InlineCode> item in{' '}
					<InlineCode>.env.production</InlineCode>, <InlineCode>.env.production.local</InlineCode>,
					and <InlineCode>.env.provider</InlineCode>. Use an encrypted{' '}
					<InlineCode>varlock("local:…")</InlineCode> value, a provider resolver call, or a
					reference; encrypt static local values with{' '}
					<InlineCode>bunx varlock encrypt --file .env.production.local</InlineCode>. Exported CI
					environment values remain allowed, and dev files are not checked.
				</Prose>

				<PanelSubheading>Move secrets to a provider (optional)</PanelSubheading>
				<Prose>
					The local encrypted file is device-bound: it cannot be shared with teammates or used from
					CI. When you need that, keep the same secrets in a provider you choose and commit a
					Varlock provider layer. Reads stay provider-agnostic: Varlock resolves the layer during{' '}
					<InlineCode>plan</InlineCode>/<InlineCode>deploy</InlineCode>, and the provider layer
					overrides matching keys from <InlineCode>.env.production.local</InlineCode>. Every
					provider stores the same five managed names —{' '}
					<InlineCode>ACCESS_TOKEN_SECRETS</InlineCode>, <InlineCode>ANON_TOKEN_SECRETS</InlineCode>
					, <InlineCode>REFRESH_TOKEN_SECRETS</InlineCode>,{' '}
					<InlineCode>REFRESH_GRACE_TOKEN_SECRETS</InlineCode>, and{' '}
					<InlineCode>HASHER_SHARD_SECRET</InlineCode> — each as one opaque value. The app owns the
					JSON ring shape and rotation rules, not the provider: do not split a ring across fields or
					use the provider’s password generator or rotation schedule for these keys.
				</Prose>
				<Prose>
					Provider credentials used by <InlineCode>.env.provider</InlineCode> — such as a service
					token or machine-account key — are declared in <InlineCode>.env.schema</InlineCode> as
					plain <InlineCode>@sensitive @internal</InlineCode> items, not plugin-specific{' '}
					<InlineCode>@type</InlineCode> decorators, which schema-only generator commands cannot
					resolve. Store their encrypted values in <InlineCode>.env.production.local</InlineCode>{' '}
					for local deploys, or inject them through the runner environment in CI.
				</Prose>
				<SecretProviderTabs />
				<Prose>
					Varlock also ships plugins for AWS Secrets Manager and SSM Parameter Store, Google Secret
					Manager, Azure Key Vault and App Configuration, HashiCorp Vault, Akeyless, and other
					password managers. See the{' '}
					<ExternalDocLink href="https://varlock.dev/plugins/overview/">
						Varlock plugin overview
					</ExternalDocLink>{' '}
					for the full list; map all five managed keys with its resolver expressions, and configure{' '}
					<InlineCode>.secrets-adapter.json</InlineCode> if{' '}
					<InlineCode>generate-secrets</InlineCode> should write them.
				</Prose>
				<PanelSubheading>Write adapter</PanelSubheading>
				<Prose>
					<InlineCode>generate-secrets</InlineCode> reads current values through Varlock and never
					knows your provider’s API. To push or rotate provider-backed values, create a tracked{' '}
					<InlineCode>.secrets-adapter.json</InlineCode> naming an executable that writes the
					values. The starter ships no provider adapter; without one, update provider values through
					the provider’s own tooling.
				</Prose>
				<CodeBlock code={adapterConfig} label=".secrets-adapter.json" />
				<Prose>The generator sends one JSON request on stdin, so values never enter argv:</Prose>
				<CodeBlock code={adapterPayload} label="Adapter request" />
				<Prose>
					Values are opaque: the adapter must write them verbatim and must not parse, normalize, or
					rotate the ring JSON.
				</Prose>
				<Prose>
					<InlineCode>createIfMissing</InlineCode> is true for{' '}
					<InlineCode>--push-provider</InlineCode>, fresh generation, and{' '}
					<InlineCode>--rotate-hasher</InlineCode> (which can add a missing hasher), and false for{' '}
					<InlineCode>--rotate</InlineCode> and <InlineCode>--retire</InlineCode> (update existing
					secrets only). <InlineCode>--rotate</InlineCode>, <InlineCode>--rotate-hasher</InlineCode>
					, and <InlineCode>--retire</InlineCode> send only changed keys; push and fresh generation
					send all five. The command runs from the repo root with the inherited environment — give
					it write-capable provider credentials, since a Varlock read token or service token may be
					read-only — ignores stdout, and surfaces stderr when it exits nonzero.
				</Prose>
				<Prose>
					After each write, the generator reads the written keys back through Varlock with caching
					skipped and fails if they do not resolve to the values just written;{' '}
					<InlineCode>.env.provider</InlineCode> must map all five managed keys to the same provider
					the adapter writes.
				</Prose>
				<PanelSubheading>Move values and switch</PanelSubheading>
				<Prose>
					With <InlineCode>.secrets-adapter.json</InlineCode> configured, push the local encrypted
					values:
				</Prose>
				<CodeBlock code={pushProviderCommand} label="With adapter: move secrets to the provider" />
				<Prose>
					Without an adapter, populate the provider with the same five values using its own tooling.
					Read each decrypted value before entering it (replace{' '}
					<InlineCode>ACCESS_TOKEN_SECRETS</InlineCode> with the managed name you need):
				</Prose>
				<CodeBlock code={revealValueCommand} label="Reveal one encrypted value" />
				<Prose>
					Use <InlineCode>bunx varlock printenv</InlineCode> with the same two{' '}
					<InlineCode>--path</InlineCode> flags when piping a value into provider CLI tooling. In
					either case, run <InlineCode>bun run alchemy plan --stage prod</InlineCode> to verify the
					provider read path before deleting local copies. After the plan reads the provider layer
					successfully, remove the five app secret lines from{' '}
					<InlineCode>.env.production.local</InlineCode> (keep bootstrap credentials the provider
					needs). When an adapter is configured, rotation commands above target the provider instead
					of the local file; without one, update provider values through its own tooling.
				</Prose>
				<DocNote title="Share or deploy from CI">
					Commit the provider layer, the plugin dependency, and{' '}
					<InlineCode>.secrets-adapter.json</InlineCode> if you use one. In CI, provide provider
					credentials through the runner environment instead of keeping a checkpoint file.
				</DocNote>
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
					<InlineCode>bun run alchemy</InlineCode>. The wrapper resolves and validates deploy values
					through Varlock against <InlineCode>.env.schema</InlineCode> plus the optional production
					layers (never <InlineCode>.env.local</InlineCode>) and starts Alchemy under{' '}
					<InlineCode>--no-env-file</InlineCode>, so an env file cannot hide a missing value.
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
									Add the hostname and live flag to <InlineCode>.env.production</InlineCode>, then
									deploy with <InlineCode>bun run alchemy deploy --stage prod</InlineCode>:
									<div className="mt-3">
										<CodeBlock code={domainEnv} label=".env.production" />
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
			<PanelSubheading>Inspect production data</PanelSubheading>
			<Prose>
				Run <InlineCode>bun run db:studio:prod</InlineCode> after the deploy that creates the
				read-only <InlineCode>studio-role</InlineCode>. The stack records its direct URL as the
				production <InlineCode>studioDatabaseUrl</InlineCode> output; the wrapper reads it through
				your Alchemy profile and passes it only to Drizzle Studio, so no URL is printed or copied
				into <InlineCode>.env.local</InlineCode>. The role can read but not write data. Existing
				deployments need one <InlineCode>bun run alchemy deploy --stage prod</InlineCode> after this
				stack change to create the role and output. Local <InlineCode>bun run db:studio</InlineCode>{' '}
				still reads <InlineCode>.env.local</InlineCode>.
			</Prose>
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
								</InlineCode>{' '}
								and deploy. Each current key id moves into <InlineCode>previous</InlineCode> and a
								fresh current key id signs new tokens; existing tokens keep verifying during the
								overlap. In local-file mode the generator updates the encrypted file directly — no
								shell sourcing; with <InlineCode>.env.provider</InlineCode> active it updates the
								provider through the configured adapter.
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
								</InlineCode>{' '}
								and deploy. Keys have no runtime TTL, so a previous entry stays active until this
								explicit removal.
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
								<InlineCode>HASHER_SHARD_SECRET</InlineCode>. The generator has no per-purpose
								rotation flag and the local file holds encrypted values, not editable ring JSON:
								prefer full <InlineCode>--rotate</InlineCode>. To rotate one ring only, generate a
								replacement ring JSON with a fresh current key id and update that key through your
								provider/adapter tooling while preserving the ring shape; in local-file mode
								construct the replacement ring JSON, run{' '}
								<InlineCode>bunx varlock encrypt --key ACCESS_TOKEN_SECRETS</InlineCode> (or the
								affected key) with the ring on stdin, and replace the existing line for that key in{' '}
								<InlineCode>.env.production.local</InlineCode> — do not append a duplicate line.{' '}
								<InlineCode>--retire &lt;kid&gt;</InlineCode> removes the old key id from every ring
								that lists it in <InlineCode>previous</InlineCode> and leaves rings where it is
								still <InlineCode>current</InlineCode>. A payload shape or derivation change must
								retire the old key id in the same deploy so stale tokens fail as weight-0
								unknown-key-id instead of charged invalid tokens.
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
				pre-existing file; with <InlineCode>.env.provider</InlineCode> active it requires the
				configured adapter. Deploy; pre-auth AuthHasher shards remap immediately, which is safe
				because the Durable Object has no durable state.
			</Prose>

			<PanelSubheading>Contain a leaked secret</PanelSubheading>
			<Prose>A leaked token secret is contained, not rotated in place:</Prose>
			<StepList
				steps={[
					{
						id: 'contain',
						content: (
							<>
								Set a fresh <InlineCode>current</InlineCode> key id and drop the exposed key id from
								the affected ring entirely in the same deploy. <InlineCode>--rotate</InlineCode>{' '}
								keeps each old current in <InlineCode>previous</InlineCode> and rotates all four
								together; then <InlineCode>--retire &lt;exposed-kid&gt;</InlineCode> before
								deploying drops an exposed id from all rings where it is previous. That rotates all
								four rings, which is safe. For narrower containment, update only the affected ring
								through provider/adapter tooling while preserving its whole ring JSON.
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
								</InlineCode>{' '}
								and deploy. Pre-auth shards remap; tokens are unaffected.
							</>
						),
					},
					{
						id: 'audit',
						content: (
							<>
								Query <InlineCode>activities</InlineCode> (and its archive if the window predates
								retention) for the exposure window with{' '}
								<InlineCode>bun run db:studio:prod</InlineCode>, a read-only production Studio
								session, or with <InlineCode>psql</InlineCode> against the direct connection string
								from the provider console. Record the retired kid and date with the environment and
								database.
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
						Add the secret declared by the selected transport to the active deploy layer, or clear
						its slot.
					</PanelRow>
					<PanelRow label="deploy env rejected">
						Set every required variable (the four token rings,{' '}
						<InlineCode>HASHER_SHARD_SECRET</InlineCode>, and <InlineCode>EMAIL_FROM</InlineCode>)
						in <InlineCode>.env.production.local</InlineCode> or the provider layer, and set{' '}
						<InlineCode>BREVO_API_KEY</InlineCode> when a slot selects Brevo; Varlock validates
						before Alchemy runs.
					</PanelRow>
					<PanelRow label="plaintext secret rejected">
						Encrypt local values with{' '}
						<InlineCode>bunx varlock encrypt --file .env.production.local</InlineCode> or replace
						them with provider resolver expressions or references; exported CI environment values
						stay allowed.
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
