import {EffectDrizzleQueryError} from 'drizzle-orm/effect-core'
import {Effect, Schedule, Schema} from 'effect'
import type {SchemaError} from 'effect/Schema'
import type {SqlError} from 'effect/sql/SqlError'

import {ArchiveCountMismatchError, ArchiveNotFoundError} from '#/db/helpers/archive-fns.ts'
import {DB} from '#/db/index.ts'
import {extractPgCode, isRollbackSafePgError} from '#/db/ops/_extract-pg-error.ts'

/**
 * Retry schedule for a raced retention batch: the same short exponential backoff
 * with jitter as `_retry.ts`. The archive call owns its transaction, so retrying
 * the effect starts a fresh transaction.
 */
const retentionRetrySchedule = Schedule.exponential('100 millis', 2).pipe(Schedule.jittered)

/**
 * Errors a retention archive batch can fail with. The batch loop handles the
 * normal end (`ArchiveNotFoundError`) and the race conditions below; the rest
 * propagate.
 */
type ArchiveRetentionBatchError =
	| ArchiveNotFoundError
	| ArchiveCountMismatchError
	| EffectDrizzleQueryError
	// @effect-diagnostics-next-line unstableApiUsage:off
	| SqlError
	| SchemaError

type ArchiveRetentionBatch = (
	limit: number,
) => Effect.Effect<{readonly length: number}, ArchiveRetentionBatchError, DB>

/**
 * Retryable retention failures: rollback-guaranteed Postgres errors, a lost
 * concurrent-archive race (`ArchiveCountMismatchError`), and a parent moved or
 * removed mid-batch (`23503` foreign-key violation). `23503` is retryable only
 * in this retention context, where the archive transaction rolled back; it is
 * deliberately not part of `retryTransientOrArchiveRace`.
 */
const isRetryableRetentionError = (error: ArchiveRetentionBatchError) =>
	isRollbackSafePgError(error) ||
	Schema.is(ArchiveCountMismatchError)(error) ||
	(Schema.is(EffectDrizzleQueryError)(error) && extractPgCode(error) === '23503')

const isParentMovedError = (error: EffectDrizzleQueryError) => extractPgCode(error) === '23503'

/**
 * Runs an archive retention job in batches of `batchSize`, one transaction per
 * attempt (the archive fn owns the transaction). A full batch keeps the loop
 * going; a short batch ends the run.
 *
 * Each batch retries up to twice, in a fresh transaction, on rollback-safe
 * Postgres errors, `ArchiveCountMismatchError`, and a parent-moved `23503`
 * foreign-key violation. Once retries are exhausted, a raced batch and a
 * parent-moved `23503` stop this run cleanly; `ArchiveNotFoundError` is the
 * normal empty end. Any other error propagates and fails the job.
 */
export const runArchiveRetentionBatches = Effect.fn('runArchiveRetentionBatches')(function* ({
	batchSize,
	archiveBatch,
}: {
	batchSize: number
	archiveBatch: ArchiveRetentionBatch
}) {
	let archivedCount = 0
	let remaining = true

	while (remaining) {
		const archivedRows = yield* archiveBatch(batchSize).pipe(
			Effect.retry({
				times: 2,
				schedule: retentionRetrySchedule,
				while: isRetryableRetentionError,
			}),
			Effect.catchTags({
				// No rows past the cutoff: normal end. A raced batch that exhausted
				// its retries stops this run too; the next scheduled run resumes from
				// whatever remains instead of spinning on a batch that keeps racing.
				ArchiveNotFoundError: () => Effect.succeed([]),
				ArchiveCountMismatchError: () => Effect.succeed([]),
				EffectDrizzleQueryError: (error) =>
					isParentMovedError(error) ? Effect.succeed([]) : Effect.fail(error),
			}),
		)

		archivedCount += archivedRows.length
		/** A short batch means nothing past the cutoff remains */
		remaining = archivedRows.length === batchSize
	}

	return archivedCount
})
