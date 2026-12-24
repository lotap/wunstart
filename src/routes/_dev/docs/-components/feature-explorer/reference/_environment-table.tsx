import {InlineCode, PanelTableHeader} from '../../doc-ui.tsx'

/** Environment variables grouped by the part of the app that reads them. */
const environmentGroups: Array<{
	name: string
	variables: Array<{name: string; description: React.ReactNode}>
}> = [
	{
		name: 'App runtime',
		variables: [
			{
				name: 'DATABASE_URL',
				description: (
					<>
						Dev, local tooling, production cron scripts, and{' '}
						<InlineCode>db:migrate:prod</InlineCode>. Postgres connection string;{' '}
						<InlineCode>branch-env</InlineCode> writes the branch database URL to{' '}
						<InlineCode>.env.local</InlineCode>, and trunk uses the committed URL. A deployed Worker
						gets its connection from the managed role: <InlineCode>HYPERDRIVE</InlineCode> when
						enabled, otherwise a bound <InlineCode>DATABASE_URL</InlineCode>.{' '}
						<InlineCode>bun run db:studio:prod</InlineCode> does not read this variable; it uses the
						prod stack’s <InlineCode>studioDatabaseUrl</InlineCode> output.
					</>
				),
			},
			{
				name: 'VITE_COOKIE_DOMAIN',
				description: (
					<>
						Deferred subdomain sharing. A production build fails if it is set: Vite would inline the
						value into the Worker and switch cookies to <InlineCode>__Http-</InlineCode> with that{' '}
						<InlineCode>Domain</InlineCode>. Production stays host-only (
						<InlineCode>__Host-Http-</InlineCode>) until the access JWE binds the session;
						development does not need it.
					</>
				),
			},
			{
				name: 'VITE_COOKIE_SUFFIX',
				description: (
					<>
						Dev only. Suffix appended to the auth and anon cookie names, written to{' '}
						<InlineCode>.env.local</InlineCode> by <InlineCode>branch-env</InlineCode> from the
						branch database name. Cookies ignore ports, so worktrees on{' '}
						<InlineCode>localhost</InlineCode> would otherwise collide.
					</>
				),
			},
		],
	},
	{
		name: 'Auth',
		variables: [
			{
				name: 'ACCESS_TOKEN_SECRETS',
				description: (
					<>
						Required. Versioned JSON key ring for access tokens: <InlineCode>current</InlineCode>{' '}
						signs new tokens and every <InlineCode>current</InlineCode>/
						<InlineCode>previous</InlineCode> entry verifies. A distinct ring is required per token
						purpose, environment, and database. Key ids are unique across the ring and capped at{' '}
						<InlineCode>MAX_TOKEN_KEY_ID_BYTES</InlineCode> serialized JWT{' '}
						<InlineCode>kid</InlineCode> header bytes; keys have no runtime TTL.
					</>
				),
			},
			{
				name: 'ANON_TOKEN_SECRETS',
				description: (
					<>
						Required. Versioned JSON key ring for anonymous identity tokens:{' '}
						<InlineCode>current</InlineCode> signs new tokens and <InlineCode>previous</InlineCode>{' '}
						entries verify. Key ids are unique across the ring and capped at{' '}
						<InlineCode>MAX_TOKEN_KEY_ID_BYTES</InlineCode> serialized JWT{' '}
						<InlineCode>kid</InlineCode> header bytes.
					</>
				),
			},
			{
				name: 'REFRESH_TOKEN_SECRETS',
				description: (
					<>
						Required. Versioned JSON key ring for refresh tokens. <InlineCode>current</InlineCode>{' '}
						signs new tokens and <InlineCode>previous</InlineCode> entries verify. Key ids are
						unique across the ring and capped at <InlineCode>MAX_TOKEN_KEY_ID_BYTES</InlineCode>{' '}
						serialized JWT <InlineCode>kid</InlineCode> header bytes.
					</>
				),
			},
			{
				name: 'REFRESH_GRACE_TOKEN_SECRETS',
				description: (
					<>
						Required. Separate versioned JSON key ring for the short-lived refresh grace token used
						during retries: <InlineCode>current</InlineCode> signs and{' '}
						<InlineCode>previous</InlineCode> entries verify. Key ids are unique across the ring and
						capped at <InlineCode>MAX_TOKEN_KEY_ID_BYTES</InlineCode> serialized JWT{' '}
						<InlineCode>kid</InlineCode> header bytes.
					</>
				),
			},
			{
				name: 'HASHER_SHARD_SECRET',
				description: (
					<>
						Required. Single random HMAC-SHA-256 key for pre-auth AuthHasher Durable Object shard
						names. Independent of the token key rings and not a ring; rotate it with{' '}
						<InlineCode>
							bun run generate-secrets --rotate-hasher --out .env.production.local
						</InlineCode>
						. With <InlineCode>.env.provider</InlineCode> active, this requires the configured
						adapter.
					</>
				),
			},
		],
	},
	{
		name: 'Email',
		variables: [
			{
				name: 'MAILPIT_URL',
				description: (
					<>
						Mailpit HTTP URL for the dev transport and inbox links.{' '}
						<InlineCode>branch-env</InlineCode> writes the resolved URL to{' '}
						<InlineCode>.env.local</InlineCode>; the compose default is{' '}
						<InlineCode>http://localhost:8025</InlineCode>.
					</>
				),
			},
			{
				name: 'EMAIL_TRANSPORT_PRIMARY',
				description: (
					<>
						Required slot. <InlineCode>mailpit</InlineCode> in development;{' '}
						<InlineCode>sendemail</InlineCode> on deployed stages unless overridden.
					</>
				),
			},
			{
				name: 'EMAIL_TRANSPORT_SECONDARY',
				description: (
					<>Optional second transport in the fallback chain; must differ from the primary.</>
				),
			},
			{
				name: 'EMAIL_TRANSPORT_TERTIARY',
				description: (
					<>Optional third transport in the fallback chain; must be distinct and non-dev.</>
				),
			},
			{
				name: 'EMAIL_FROM',
				description: (
					<>
						Production requires a verified sender address in a deploy layer (or exported shell
						environment); the template sender is rejected on deployed stages. Development defaults
						to <InlineCode>noreply@wunstart.com</InlineCode> and can be overridden in{' '}
						<InlineCode>.env.local</InlineCode>.
					</>
				),
			},
			{
				name: 'APP_URL',
				description: (
					<>
						Public origin that builds the wordmark, footer URL text, account recovery and
						reactivation addresses, and sign-up address, and gates every rendered email{' '}
						<InlineCode>href</InlineCode>/<InlineCode>src</InlineCode> to its origin (rejecting
						relative/foreign URLs and a <InlineCode>&lt;base&gt;</InlineCode> tag). Trailing slashes
						are trimmed from the built account addresses. The forwarder passes the dev port;
						production reads the deployed Worker URL.
					</>
				),
			},
			{
				name: 'BREVO_API_KEY',
				description: (
					<>
						Brevo API key. Required only when <InlineCode>brevo</InlineCode> is used.
					</>
				),
			},
		],
	},
	{
		name: 'Deployment',
		variables: [
			{
				name: 'ALCHEMY_STAGE',
				description: (
					<>
						Dev stage written by <InlineCode>branch-env</InlineCode> (
						<InlineCode>dev_&lt;VITE_COOKIE_SUFFIX&gt;</InlineCode>). Deployed commands pass{' '}
						<InlineCode>--stage prod</InlineCode>; other stages fail closed.
					</>
				),
			},
			{
				name: 'PROD_DOMAIN',
				description: (
					<>
						Custom domain for the production Worker. Only used when{' '}
						<InlineCode>PROD_DOMAIN_LIVE=true</InlineCode>; the zone must pre-exist.
					</>
				),
			},
			{
				name: 'PROD_DOMAIN_LIVE',
				description: (
					<>
						<InlineCode>false</InlineCode> deploys on <InlineCode>workers.dev</InlineCode>;{' '}
						<InlineCode>true</InlineCode> attaches <InlineCode>PROD_DOMAIN</InlineCode> and disables{' '}
						<InlineCode>workers.dev</InlineCode>.
					</>
				),
			},
			{
				name: 'HYPERDRIVE_ENABLED',
				description: (
					<>
						Defaults to <InlineCode>true</InlineCode>. <InlineCode>false</InlineCode> keeps the
						managed database and app role and binds <InlineCode>DATABASE_URL</InlineCode> instead of
						Hyperdrive.
					</>
				),
			},
		],
	},
	{
		name: 'Local tooling',
		variables: [
			{
				name: 'DEV_PORT',
				description: (
					<>
						Human dev server port. Defaults to <InlineCode>3000</InlineCode>; written by{' '}
						<InlineCode>branch-env</InlineCode>.
					</>
				),
			},
			{
				name: 'AGENT_DEV_PORT',
				description: (
					<>
						Shared agent server port in <InlineCode>3100–3199</InlineCode>; written by{' '}
						<InlineCode>branch-env</InlineCode>.
					</>
				),
			},
			{
				name: 'AGENT_DEV_IDLE_MS',
				description: (
					<>
						Agent server idle timeout. Defaults to <InlineCode>900000</InlineCode> (15 minutes).
					</>
				),
			},
			{
				name: 'AGENT_DEV_MAX_SERVERS',
				description: (
					<>
						Maximum agent servers per worktree. Defaults to <InlineCode>4</InlineCode>.
					</>
				),
			},
			{
				name: 'POSTGRES_PORT',
				description: (
					<>
						Docker Compose host port for Postgres. Defaults to <InlineCode>5432</InlineCode>.
					</>
				),
			},
			{
				name: 'MAILPIT_SMTP_PORT',
				description: (
					<>
						Docker Compose host port for Mailpit SMTP. Defaults to <InlineCode>1025</InlineCode>.
					</>
				),
			},
			{
				name: 'MAILPIT_HTTP_PORT',
				description: (
					<>
						Docker Compose host port for Mailpit HTTP. Defaults to <InlineCode>8025</InlineCode>.
					</>
				),
			},
		],
	},
]

/** Add break opportunities after underscores so long names wrap in the table. */
function EnvironmentVariableName({name}: {name: string}) {
	const segments = name.split('_')

	return (
		<code className="font-mono text-sm text-foreground">
			{segments.map((segment, index) => (
				// oxlint-disable-next-line react/no-array-index-key react-doctor/no-array-index-as-key -- segments are positional
				<span key={index}>
					{segment}
					{index < segments.length - 1 && (
						<>
							_<wbr />
						</>
					)}
				</span>
			))}
		</code>
	)
}

export function EnvironmentTable() {
	return (
		<div className="overflow-hidden rounded-xl border">
			<table className="w-full table-fixed text-left">
				<caption className="sr-only">Environment variables</caption>
				<thead>
					<tr className="border-b">
						<PanelTableHeader scope="col" className="w-2/5 px-5 py-4">
							Variable
						</PanelTableHeader>
						<PanelTableHeader scope="col" className="px-5 py-4">
							Used for
						</PanelTableHeader>
					</tr>
				</thead>
				{environmentGroups.map((group) => (
					<tbody key={group.name}>
						<tr className="border-t">
							<PanelTableHeader colSpan={2} scope="colgroup" className="px-5 py-3">
								{group.name}
							</PanelTableHeader>
						</tr>
						{group.variables.map((envVar) => (
							<tr key={envVar.name} className="border-t align-top">
								<th scope="row" className="px-5 py-4 text-left font-normal">
									<EnvironmentVariableName name={envVar.name} />
								</th>
								<td className="px-5 py-4 text-base leading-relaxed text-muted-foreground">
									{envVar.description}
								</td>
							</tr>
						))}
					</tbody>
				))}
			</table>
		</div>
	)
}
