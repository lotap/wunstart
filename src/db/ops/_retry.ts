import {Effect, Schedule, Schema} from 'effect'

import {ArchiveCountMismatchError} from '#/db/helpers/archive-fns.ts'

import {isRollbackSafePgError} from './_extract-pg-error.ts'
import {extractErrorProps} from './ops-error.ts'
import {ServiceUnavailableError, serviceUnavailableFailure} from './service-unavailable-error.ts'

const transientDbRetrySchedule = Schedule.exponential('100 millis', 2).pipe(Schedule.jittered)

const retryOn =
	(
		whilePredicate: (cause: unknown) => boolean,
		convertPredicate: (cause: unknown) => boolean = whilePredicate,
	) =>
	<A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E | ServiceUnavailableError, R> =>
		effect.pipe(
			Effect.retry({
				times: 2,
				schedule: transientDbRetrySchedule,
				while: whilePredicate,
			}),
			Effect.mapError((error) =>
				convertPredicate(error)
					? serviceUnavailableFailure({meta: extractErrorProps(error)})
					: error,
			),
		)

/**
 * Retries a failing effect only on Postgres errors that guarantee the statement
 * and enclosing transaction were aborted: deadlocks, serialization conflicts,
 * lock/statement timeouts. Connection drops are deliberately excluded — they
 * can occur after COMMIT but before the response arrives, so re-running the
 * transaction could duplicate non-repeatable work (activities, credential
 * changes, restore/removal side effects). Once bounded retries are exhausted,
 * rollback-safe Postgres errors convert to the weight-0
 * `ServiceUnavailableError` (`runOp` maps it to 503).
 *
 * Safe around `db.transaction(...)` calls: every statement inside rolls back on
 * failure, so a retry re-runs the work in a fresh transaction. Do not wrap
 * individual statements inside the transaction, as Postgres aborts the
 * transaction on the first error.
 */
export const retryTransientDb = retryOn(isRollbackSafePgError)

/**
 * Retries on rollback-guaranteed Postgres failures or a lost concurrent-archive
 * race.
 *
 * An archive reads its rows, inserts copies, then deletes by id. Two writers
 * can both select the same row; the loser’s delete succeeds but returns zero
 * rows, and the application-level count check raises
 * `ArchiveCountMismatchError`. The transaction is still healthy at that point,
 * but catching the error here would commit the loser’s archive insert as a
 * duplicate. Let it roll the transaction back and retry; the next attempt sees
 * no active row and can return the winner’s archive row.
 *
 * Connection drops are excluded for the same reason as {@link retryTransientDb}:
 * the first attempt may have committed already. Rollback-safe Postgres errors
 * convert to `ServiceUnavailableError` after exhaustion; `ArchiveCountMismatchError`
 * retries but is left as its own class.
 *
 * Use for any transaction that can retire a row another writer may archive
 * (the sign-in/sign-up flows that retire an Anon, for example).
 */
export const retryTransientOrArchiveRace = retryOn(
	(error) => isRollbackSafePgError(error) || Schema.is(ArchiveCountMismatchError)(error),
	isRollbackSafePgError,
)

/**
 * Retries a failing effect only on server-issued Postgres errors that guarantee the
 * statement aborted: deadlocks, serialization conflicts, lock/statement timeouts.
 * Never on connection errors, which can fire after a standalone statement already
 * committed (response lost mid-flight) and would double-apply on re-execution.
 * Once bounded retries are exhausted, rollback-safe Postgres errors convert to
 * `ServiceUnavailableError`.
 *
 * Use for non-idempotent standalone statements (e.g. `SET attempts = attempts + 1`).
 */
export const retryRollbackSafeDb = retryOn(isRollbackSafePgError)
