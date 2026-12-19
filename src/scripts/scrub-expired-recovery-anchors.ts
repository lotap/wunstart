import {Effect} from 'effect'

import {dbLayer} from '#/db/index.ts'
import {scrubExpiredRecoveryAnchors} from '#/db/ops/system/scrub-expired-recovery-anchors.ts'

/**
 * Standalone runner for the expired email-change recovery anchor scrub.
 *
 * Cloudflare Workers runs this via the `scheduled` handler (src/server.ts).
 * Other platforms (e.g. a VPS system cron) run this file directly:
 *
 *   bun run scrub-expired-recovery-anchors
 *
 * Requires DATABASE_URL in the environment (see the `scrub-expired-recovery-anchors` script in package.json).
 */
async function main() {
	try {
		// Cron entry point: the DB layer is provided once per run.
		// `Effect.scoped` closes the layer's scope after the run (success or failure),
		// which runs the pool's release handler (`pool.end()`), so no connections linger.
		await Effect.runPromise(
			// oxlint-disable-next-line effecttsgo/strict-effect-provide
			scrubExpiredRecoveryAnchors({}).pipe(Effect.provide(dbLayer), Effect.scoped),
		)
	} catch (error) {
		console.error(error)
		process.exitCode = 1
	}
}

void main()
