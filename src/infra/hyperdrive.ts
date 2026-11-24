import * as Cloudflare from '@alchemy.run/cloudflare'
import * as Effect from 'effect/Effect'

import {ProdDb} from './db.ts'

/**
 * The managed database always exists on `prod`; only the Hyperdrive connection
 * is optional. One effect builds both, so `ProdDb` is evaluated once and the
 * Website can protect the graph in either mode.
 */
export const ProdGraph = (input: {hyperdrive: boolean}) =>
	Effect.gen(function* () {
		const db = yield* ProdDb

		const hyperdrive = input.hyperdrive
			? yield* Cloudflare.Hyperdrive.Connection('prod-hyperdrive', {
					origin: db.appRole.origin,
					dev: db.appRole.pooledOrigin,
					caching: {disabled: true},
				})
			: undefined

		return {db, hyperdrive}
	})

/** The unresolved graph effect; the Website yields it once so `protect` covers it. */
export type ProdGraphEffect = ReturnType<typeof ProdGraph>
