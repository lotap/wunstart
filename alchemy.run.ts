import * as Cloudflare from '@alchemy.run/cloudflare'
import * as Alchemy from 'alchemy'
import * as Config from 'effect/Config'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'

import {appInfo} from './src/app-info.ts'
import {databaseProviders} from './src/infra/db.ts'
import {ProdGraph} from './src/infra/hyperdrive.ts'
import {assertDistinctSecrets} from './src/infra/secrets.ts'
import {buildWebsite} from './src/infra/website.ts'

/** Template identities that `app-identity` must replace before a deployed stage. */
const TEMPLATE_APP_NAMES = new Set<string>(['wunstart', 'tanstack-start-app'])

/**
 * Alchemy builds a stack's providers and state layer at its synthetic
 * `placeholder` stage for account-wide provider discovery (`profile edit`) and
 * scans without running the program. Resolve the configured prod state store
 * there so auth providers can load before any deployment is addressed; the
 * program still rejects the placeholder and every unknown real stage.
 */
const PROVIDER_DISCOVERY_STAGE = 'placeholder'

/** A stack whose state and secrets are chosen per stage. */
export default Alchemy.Stack(
	appInfo.name,
	{
		// Provider credentials, not app dependencies: a database swap edits
		// `src/infra/db.ts`, never this file.
		providers: databaseProviders.pipe(Layer.provideMerge(Cloudflare.providers())),
		// Stage-keyed: dev stages never leave the checkout; `prod` uses the
		// account's state store (bootstrap first).
		state: Layer.unwrap(
			Effect.gen(function* () {
				const stage = yield* Alchemy.Stage
				const dev = yield* Alchemy.ALCHEMY_DEV.pipe(Effect.orDie)

				// `alchemy dev` only emulates providers; prod state must never see it.
				if (stage === 'prod' && dev) {
					return yield* Effect.die(new Error('alchemy dev may not run the prod stage'))
				}

				if (stage === PROVIDER_DISCOVERY_STAGE) return Cloudflare.state()

				if (stage.startsWith('dev_')) return Alchemy.localState()

				// Fail closed here: the state layer builds before the stack effect, so
				// an unknown stage must not bootstrap the remote store first.
				if (stage !== 'prod') {
					return yield* Effect.die(new Error(`stage not configured: ${stage}`))
				}

				return Cloudflare.state()
			}),
		),
		// Exported from the deploy shell (the dev wrapper exports `.env.local`).
		// Swap in the Infisical provider here; nothing else moves.
		secrets: Alchemy.Secrets.ProcessEnv(),
	},
	Effect.gen(function* () {
		const stage = yield* Alchemy.Stage
		const devStage = stage.startsWith('dev_')
		const devCommand = yield* Alchemy.ALCHEMY_DEV.pipe(Effect.orDie)

		// The state layer keys local state by stage prefix, but provider mode
		// follows the command: `deploy`/`plan` run providers live. Reject a dev_
		// stage outside `alchemy dev` before declaring resources so a live command
		// cannot reconcile against local state and skip the production guards.
		if (devStage && !devCommand) {
			return yield* Effect.die(new Error(`dev stage ${stage} only runs under alchemy dev`))
		}

		const local = devStage

		if (!local && TEMPLATE_APP_NAMES.has(appInfo.name)) {
			return yield* Effect.die(new Error('rename the app before deploying (bun run app-identity)'))
		}

		// Fail closed: a new stage is a deliberate selector edit.
		if (!local && stage !== 'prod') {
			return yield* Effect.die(new Error(`stage not configured: ${stage}`))
		}

		const hyperdriveEnabled = yield* Config.Boolean('HYPERDRIVE_ENABLED').pipe(
			Config.withDefault(true),
		)

		// One effect builds the managed database and, unless opted out, the
		// Hyperdrive connection. `ProdDb` is evaluated once; the Website yields the
		// graph while building its env, so `protect` reaches every prod resource.
		const graph = local ? undefined : ProdGraph({hyperdrive: hyperdriveEnabled})

		// Deployed stages only: `.env.development` intentionally shares pairs.
		if (!local) {
			yield* assertDistinctSecrets
		}

		// Agent servers expose AGENT_DEV_PORT; human servers expose DEV_PORT. The
		// forwarder owns whichever is set, so links must use that port.
		const agent = (yield* Config.String('DEV_ROLE').pipe(Config.withDefault('human'))) === 'agent'

		const publicPort = local
			? yield* Config.String(agent ? 'AGENT_DEV_PORT' : 'DEV_PORT')
			: undefined

		const Website = buildWebsite({stage, graph, publicPort}).pipe(
			Alchemy.RemovalPolicy.protect(!local),
		)

		const {website, studioDatabaseUrl} = yield* Website

		return studioDatabaseUrl === undefined
			? {url: website.url}
			: {url: website.url, studioDatabaseUrl}
	}),
)
