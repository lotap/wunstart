# Alchemy deployment

Alchemy is the deployment owner. `alchemy.run.ts` declares the stack; `src/infra/`
declares resources. Wrangler is not in the path, and there is no
`wrangler.jsonc`, `@cloudflare/vite-plugin`, `cf-typegen`, or
`worker-configuration.d.ts`.

## Module layout

| File | Owns |
| --- | --- |
| `alchemy.run.ts` | stage, providers, state, secrets option, Website |
| `.env.schema` | deploy-time Varlock env declaration, sensitivity, requiredness |
| `tools/pkg-scripts/alchemy.sh` | isolated Alchemy entry; Varlock wraps `plan`/`deploy` |
| `src/infra/db.ts` | `databaseProviders` and `ProdDb` (`{database, appRole}`) |
| `src/infra/hyperdrive.ts` | `ProdGraph`: managed DB + optional Hyperdrive |
| `src/infra/email.ts` | `EMAIL`, slots, `EMAIL_FROM`, transport secrets; `EmailEnv` / `EmailRuntimeEnv` |
| `src/infra/secrets.ts` | deployed-only secret checks |
| `src/infra/website.ts` | `Website.Vite`, domain, cron, bindings, `APP_URL`, `WebsiteEnv` |
| `src/email/transports/registry.ts` | transports, fixed slots, per-stage defaults |
| `src/env.d.ts` | global `Cloudflare.Env extends WebsiteEnv` |

The app names capabilities, not vendors. A database swap edits
`src/infra/db.ts`; the stack imports `databaseProviders` and `ProdDb` and never
names PlanetScale. An email swap edits the transport module, the registry, the
`layer.ts` service/sender wiring, and `providerEnv` in `src/infra/email.ts`; the stack and
stage matrix do not change.

## Stages and state

Only `dev_*` and `prod` exist. The selector fails closed:

- `dev_<VITE_COOKIE_SUFFIX>` uses `Alchemy.localState()` under `.alchemy/`
  and runs only under `alchemy dev` (the stack rejects the stage under
  `deploy`/`plan`, whose providers run live); no account or network.
  `branch-env` writes `ALCHEMY_STAGE` and the suffix.
- `prod` uses `Cloudflare.state()`. The default store is the account-level
  `alchemy-state-store` Worker; rows are keyed by stack + stage. Bootstrap it
  once per Cloudflare account with `bun run alchemy state bootstrap --backend
  cloudflare` (`--backend` addresses the provider store directly). After
  bootstrap, `plan` is read-only.
- `placeholder` is Alchemy’s synthetic provider-discovery stage: it builds
  providers and the state layer without running the program for `profile edit`
  and account-wide scans. The state layer resolves `Cloudflare.state()` there;
  the program still rejects the placeholder.
- `alchemy dev` refuses `prod`: the state layer dies before
  `Cloudflare.state()` because dev providers are emulated and must never write
  prod rows.
- Any other real stage dies in the state layer. A `dev_*` stage under
  `deploy`/`plan` dies in the stack effect before declaring resources. Adding
  staging or previews is a deliberate selector branch plus one resource
  factory; previews use a `PostgresBranch` of a staging database, never
  production.

Profiles (`~/.alchemy`) authenticate Cloudflare and PlanetScale; they hold no
app secrets. The `secrets` option is `Alchemy.Secrets.ProcessEnv()`: dev uses
the `dev`/`agent-dev` dotenv overlay, and prod exports values in the deploy
shell. A future resolver plugin can feed the same schema entries without
changing app code. Deploy through `bun run alchemy`: for `plan` and `deploy`,
`tools/pkg-scripts/alchemy.sh` runs `varlock run --inject vars --path
.env.schema -- bun --no-env-file …` (node fallback analogous); other commands
run the bin under `bun --no-env-file` directly. The wrapper unsets
`npm_execpath`. A package script that runs the bin directly lets its Bun child
load `.env.production`/`.env.local` and bypasses Varlock validation.

## Dev path

`bun run dev` is `dotenv … -- sh tools/pkg-scripts/dev.sh`. `dev.sh` starts
`alchemy dev --stage "$ALCHEMY_STAGE"` through the package wrapper and the
fixed-port forwarder. `agent-dev.sh` starts the same script with `--agent` on
`AGENT_DEV_PORT`; `--fresh` uses `dev_<suffix>_<port>` so local state stays
separate. The forwarder parses the printed Alchemy proxy URL, retargets when a
reload prints a new one, listens on both IPv4 and IPv6 loopback, forwards
byte-for-byte to `127.0.0.1`, and owns the agent idle timer: it resets on a
proxied non-WebSocket HTTP request (including keep-alive requests) and on a
`src/` file change, not on HMR heartbeats or TCP probes. `agent-dev start`
waits for the forwarder listener, not an HTTP probe; probing the dev server
before it can serve can wedge this release.

## Database and Hyperdrive

`ProdDb` is `PostgresDatabase('app-db', {region: {slug: 'aws-us-east-2'}, clusterSize:
'PS_5', replicas: 0, migrations: './src/db/migrations', deletionProtection: true})` plus
`PostgresRole('app-role', {database, branch: 'main', inheritedRoles:
['pg_read_all_data', 'pg_write_all_data']})`.

- Production is the database's `main` branch; do not branch production.
- `migrations` reads the Drizzle v1 layout (`<timestamp>_<name>/migration.sql`
  plus `snapshot.json`), tracks applied files in `__alchemy_migrations`, and
  adopts an existing Drizzle history. History is forward-only.
- Hyperdrive uses `appRole.origin` (5432) and `appRole.pooledOrigin` (6432) with
  `caching: {disabled: true}`. URL consumers use `connectionUrl` /
  `connectionUrlPooled`, already `Redacted<string>`; never stack poolers.
- `HYPERDRIVE_ENABLED=false` skips only the connection. `ProdDb` and the role
  still exist, and the Website binds `appRole.connectionUrl` as `DATABASE_URL`
  (`secret_text`). `src/db/index.ts` prefers `DATABASE_URL` and fails with
  `DbConfigError` when neither it nor `HYPERDRIVE` exists.

`db:migrate:prod` is guarded break-glass, not the primary path: it requires
`PROD_MIGRATE_CONFIRM=1`, rejects loopback hosts, and warns that the tracker
will not record the run.

## Email

The registry keeps senders and Mailpit separate because they are different
shapes: senders provide `send(message)` and form the fallback chain; Mailpit is
the whole local `EmailService` and loads only in dev. `TRANSPORT_SLOTS` fixes the
three env names; `emailDefaults` sets `mailpit` for dev and `sendemail` for
deployed stages. `src/email/layer.ts` reads the slots in order, validates the
names, and builds the chain; `src/infra/email.ts` binds the same registry plus
each selected transport's declared secrets. `EMAIL_FROM` is bound once;
deployed stages require it and reject the template sender, while dev defaults
to the template.

Add a transport in the transport module, its `transports` entry, and its
`providerEnv` line in `src/infra/email.ts`, then wire it in `layer.ts`: add
its service and sender, yield the service in `emailServiceLayer`, add its
`senders` entry, and merge its layer into `Layer.mergeAll(sendEmailLayer,
brevoLayer)`. Then select it in a slot and set `EMAIL_FROM` plus its declared
secret. The registry's `satisfies` types make a missing sender or env map a
compile error.

## Secrets

`assertDistinctSecrets` runs only on deployed stages. It reads the four
`*_SECRETS` names and `HASHER_SHARD_SECRET` through `Config.Redacted` (a
missing name is a ConfigError), parses each versioned JSON key ring (`current`
plus a `previous` array, using the parser mirrored from
`src/lib/token-secrets.ts` in `tools/helpers/token-secrets.ts`), and rejects a
ring equal to the committed `.env.development` value, any entry whose secret
is committed there (including the dummy `key-id`/`random-secret`, `foo`/`bar`,
and purpose entries), a secret shared across entries, rings, or the hasher
shard secret, and any secret shorter than 32 bytes. The hasher shard secret is
a single independent random key, not a ring. Keys have no runtime expiry.
`bun run generate-secrets --out .env.production.local`
emits four fresh `randomBytes(32)` key rings and `HASHER_SHARD_SECRET` (mode
600, gitignored, values never printed); `--rotate` moves each token ring’s
current into `previous` and adds a fresh current, `--rotate-hasher` replaces
`HASHER_SHARD_SECRET` (adding it to a pre-existing file), and `--retire <kid>`
removes a matching `previous` key id from each ring that carries it after its
tokens have expired. The pure parse/serialize/rotate/retire helpers live in
`tools/helpers/token-secrets.ts`; file writing stays in
`tools/pkg-scripts/generate-secrets.ts`. Dev is exempt from the deployed
checks because `.env.development` intentionally shares dummy key rings and a
dummy hasher shard secret.

## Deploy env validation (Varlock)

`.env.schema` at the repo root is the deploy-time env contract and
`package.json` sets `varlock.loadPath` to it. Only `plan` and `deploy` go
through `varlock run --inject vars --path .env.schema -- …`; `profile`, `state`,
`destroy`, `dev`, agent dev, migrations, and cron scripts keep their existing
loaders. `--path .env.schema` treats the schema as a single file, so Varlock
never loads `.env.local` or `.env.development`; process env has the highest
precedence (ambient provider credentials pass through unchanged), so production
values must be exported into the deploy shell. `--inject vars` omits the
`__VARLOCK_ENV` config blob, and `--no-env-file` keeps the child Bun process
from loading env files. The wrapper exports `VARLOCK_TELEMETRY_DISABLED=1` and
`DO_NOT_TRACK=1`; piped output is redacted for `@sensitive` items by default
(interactive TTY output passes through). Varlock owns names, requiredness,
simple types, sensitivity, and future resolution; token key-ring parsing,
hasher-shard-secret checks, email selection, and other domain checks stay in
app code. A new
env binding adds a schema item (with `@sensitive` when appropriate); a future
secret-manager plugin belongs in `.env.schema`, while token-ring and
hasher-secret rotation stay through `generate-secrets` rather than a
provider’s generic random rotation. No `@varlock/cloudflare-integration`, Vite integration, generated
types, or runtime injection are used.

## Website and guards

`buildWebsite` binds `DATABASE_URL` or `HYPERDRIVE`, the email seam, the
`AUTH_HASHER` Durable Object, the token secrets, `HASHER_SHARD_SECRET`, and
`APP_URL` (`Workers.URL` on prod; the forwarder's public port in dev). It sets
`main: './src/server.ts'`, `compatibility` with `nodejs_compat`, the prod-only
`30 6 * * *` cron, `workersDev` true until the domain is live, and `domain`
from `PROD_DOMAIN` (`null` when `PROD_DOMAIN_LIVE=false`, so a false flip
detaches). `PROD_DOMAIN_LIVE=true` requires a real hostname; placeholders and
empty values die before apply. The Website is piped through
`RemovalPolicy.protect(!local)`; the policy reaches resources declared inside
the effect, including those yielded by `ProdGraph`.

A production build guard in `vite.config.ts` fails when `VITE_COOKIE_DOMAIN` is
set: Vite loads `.env.local` in the build too, and the value would inline into
the Worker and switch cookies to `__Http-` subdomain sharing. Production stays
host-only (`__Host-Http-`) until the access JWE binds the session.

## Types

`WebsiteEnv` is one explicit object type (`EmailRuntimeEnv` plus the fixed
bindings); `Cloudflare.InferEnv` over the three stage shapes is a union, so it
is not used. `src/env.d.ts` uses a local type alias before the interface
because `interface Env extends import('./infra/website.ts').WebsiteEnv {}`
silently contributes nothing. `@cloudflare/workers-types` supplies the global
`Env`; `buildWebsite` is not named `makeWebsite` because the local lint rule
reserves `make[A-Z]` for service constructors.

## Verification and teardown

`bun run check`, `bun run test:lint`, and `bun run validate-setup` are the static
gates. `alchemy plan --stage prod` must be clean in a renamed fork; in the
template checkout it fails the name guard by design. Deploy first with
`PROD_DOMAIN_LIVE=false`, smoke-test `workers.dev`, then attach the domain.
Verify the Hyperdrive config reports caching disabled, host-only cookies, the
security headers, and the client-IP assumption (only `cf-connecting-ip` is
trusted). Rehearse destroy guards on a throwaway stack; never run
`alchemy destroy --stage prod` against the template. Adopting existing resources is a separate migration: use provider `lookup` resources and the adopt policy, and never point the greenfield stack at existing resources without an explicit plan.
