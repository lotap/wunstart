import handler from '@tanstack/react-start/server-entry'
import {Cause, Effect, Exit} from 'effect'

import {dbLayer} from '#/db/index.ts'
import {archiveExpiredEmailVerifications} from '#/db/ops/system/archive-expired-email-verifications.ts'
import {archiveOldActivities} from '#/db/ops/system/archive-old-activities.ts'
import {purgeAuthAttempts} from '#/db/ops/system/purge-auth-attempts.ts'
import {purgeRestoreGrants} from '#/db/ops/system/purge-restore-grants.ts'
import {scrubExpiredRecoveryAnchors} from '#/db/ops/system/scrub-expired-recovery-anchors.ts'

export {AuthHasher} from './durable-objects/auth-hasher.ts'

/** Runs one scheduled job without stopping the others when it fails. */
const captureFailure = <A, E, R>(job: Effect.Effect<A, E, R>) =>
	job.pipe(
		Effect.exit,
		Effect.map((exit) => (Exit.isFailure(exit) ? Cause.pretty(exit.cause) : null)),
	)

/** Daily jobs: archive activities, purge auth attempts, purge restore grants, scrub expired recovery anchors, archive expired email verifications. */
const scheduled = async () => {
	const outcomes = await Effect.runPromise(
		// oxlint-disable-next-line effecttsgo/strict-effect-provide
		Effect.all(
			[
				captureFailure(archiveOldActivities({})),
				captureFailure(purgeAuthAttempts({})),
				captureFailure(purgeRestoreGrants({})),
				captureFailure(scrubExpiredRecoveryAnchors({})),
				captureFailure(archiveExpiredEmailVerifications({})),
			],
			{concurrency: 'unbounded'},
		).pipe(Effect.provide(dbLayer)),
	)

	const failures = outcomes.filter((cause) => cause !== null)

	if (failures.length)
		throw new Error(`scheduled run failed (${failures.length} job(s)):\n${failures.join('\n')}`)
}

export default {fetch: handler.fetch, scheduled}
