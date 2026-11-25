import * as Cloudflare from '@alchemy.run/cloudflare'
import * as Config from 'effect/Config'
import * as Effect from 'effect/Effect'

import {appInfo} from '../app-info.ts'
import type {AuthHasher} from '../durable-objects/auth-hasher.ts'
import {emailEnv} from './email.ts'
import type {EmailRuntimeEnv} from './email.ts'
import type {ProdGraphEffect} from './hyperdrive.ts'

export const buildWebsite = (input: {
	stage: string
	graph: ProdGraphEffect | undefined
	/** Public dev port from the forwarder; `undefined` on deployed stages. */
	publicPort: string | undefined
}) =>
	Effect.gen(function* () {
		const prod = input.stage === 'prod'
		const dev = input.stage.startsWith('dev_')
		const domainLive = yield* Config.Boolean('PROD_DOMAIN_LIVE').pipe(Config.withDefault(false))
		const prodDomain = (yield* Config.String('PROD_DOMAIN').pipe(Config.withDefault(''))).trim()

		// One yield builds the managed database and, unless opted out, Hyperdrive.
		const graph = input.graph === undefined ? undefined : yield* input.graph

		// No provider knowledge here: the email seam owns selection, validation,
		// and provider secrets.
		const email = yield* emailEnv({dev})

		/**
		 * Dev links must point at the forwarder, not at the ephemeral Vite URL
		 * `Worker.URL` resolves to under `alchemy dev`. The caller passes the port
		 * for this server's role, so an agent server never links to the human one.
		 */
		const appUrl =
			input.publicPort === undefined
				? Cloudflare.Workers.URL
				: `http://localhost:${input.publicPort}`

		const hostname =
			/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i

		if (
			prod &&
			domainLive &&
			(prodDomain === '' || prodDomain.includes('<your-') || !hostname.test(prodDomain))
		) {
			return yield* Effect.die(
				new Error('PROD_DOMAIN must be a real hostname when PROD_DOMAIN_LIVE=true'),
			)
		}

		const domain = prod ? (domainLive ? prodDomain : null) : undefined

		if (prod && !domainLive) {
			yield* Effect.logWarning(
				'workers.dev remains publicly reachable while PROD_DOMAIN_LIVE=false; attach PROD_DOMAIN before inviting users',
			)
		}

		const baseEnv = {
			...(graph === undefined
				? {DATABASE_URL: Config.Redacted('DATABASE_URL')}
				: graph.hyperdrive === undefined
					? {
							// Already a Redacted URL; binds as `secret_text`.
							DATABASE_URL: graph.db.appRole.connectionUrl,
						}
					: {HYPERDRIVE: graph.hyperdrive}),
			...email,
			AUTH_HASHER: Cloudflare.DurableObject('AUTH_HASHER', {
				className: 'AuthHasher',
			}),
			ACCESS_TOKEN_SECRETS: Config.Redacted('ACCESS_TOKEN_SECRETS'),
			ANON_TOKEN_SECRETS: Config.Redacted('ANON_TOKEN_SECRETS'),
			REFRESH_TOKEN_SECRETS: Config.Redacted('REFRESH_TOKEN_SECRETS'),
			REFRESH_GRACE_TOKEN_SECRETS: Config.Redacted('REFRESH_GRACE_TOKEN_SECRETS'),
			APP_URL: appUrl,
		}

		const env = dev
			? {
					...baseEnv,
					VITE_COOKIE_SUFFIX: Config.String('VITE_COOKIE_SUFFIX'),
					// The Worker reads MAILPIT_URL through Config; without this
					// binding it falls back to :8025 instead of the branch port.
					MAILPIT_URL: Config.String('MAILPIT_URL'),
				}
			: baseEnv

		return yield* Cloudflare.Website.Vite('Website', {
			// The app identity is the Worker name; `app-identity` owns it.
			name: prod ? appInfo.name : undefined,
			main: './src/server.ts',
			domain,
			workersDev: !prod || !domainLive,
			crons: prod ? ['30 6 * * *'] : undefined,
			compatibility: {
				date: '2026-06-16',
				flags: ['nodejs_compat'],
			},
			env,
		})
	})

export type WebsiteResource = Effect.Success<ReturnType<typeof buildWebsite>>

/**
 * The Worker's env as `cloudflare:workers` exposes it. The three stage shapes
 * (dev, prod with Hyperdrive, prod without) share one object type so the
 * global `Cloudflare.Env` augmentation can extend it.
 */
export type WebsiteEnv = EmailRuntimeEnv & {
	DATABASE_URL?: string
	HYPERDRIVE?: Hyperdrive
	AUTH_HASHER: DurableObjectNamespace<AuthHasher>
	ACCESS_TOKEN_SECRETS: string
	ANON_TOKEN_SECRETS: string
	REFRESH_TOKEN_SECRETS: string
	REFRESH_GRACE_TOKEN_SECRETS: string
	APP_URL: string
	VITE_COOKIE_SUFFIX?: string
	MAILPIT_URL?: string
}
