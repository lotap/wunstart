import {sql} from 'drizzle-orm'
import {Effect} from 'effect'

import type {QueryExecutor, Tx} from './types.ts'

/** Captures one database timestamp for `evaluatedAt` after all state claims are held. */
export const captureEvaluatedAt = Effect.fn('captureEvaluatedAt')(function* (qx: QueryExecutor) {
	const [row] = yield* qx
		.select({evaluatedAt: sql<Date>`clock_timestamp()`})
		.from(sql`(SELECT 1) AS one`)

	if (!row) return yield* Effect.die(new Error('Problem reading database time'))

	return row.evaluatedAt
})

/**
 * Runs one claim/lock step, then captures the evaluation time after its wait.
 * Any later wait that can change the evaluation needs a fresh capture.
 */
export const claimAndCaptureEvaluatedAt = <A, E, R>(tx: Tx, claim: Effect.Effect<A, E, R>) =>
	claim.pipe(
		Effect.flatMap((claimed) =>
			captureEvaluatedAt(tx).pipe(Effect.map((evaluatedAt) => ({claimed, evaluatedAt}) as const)),
		),
	)

/** True when a stored deadline is still in the future at the evaluation time. */
export const isLiveAt = (expiresAt: Date | null, evaluatedAt: Date) =>
	expiresAt !== null && expiresAt.getTime() > evaluatedAt.getTime()
