import {EffectDrizzleQueryError} from 'drizzle-orm/effect-core'
import {Effect, Schedule, Schema} from 'effect'

import {ArchiveCountMismatchError} from '#/db/helpers/archive-fns.ts'
import * as recoveriesCascades from '#/db/models/email-change-recoveries/cascades.ts'
import {RECOVERY_ANCHOR_RETENTION_WINDOW} from '#/db/models/email-change-recoveries/consts.ts'
import * as recoveriesQueries from '#/db/models/email-change-recoveries/queries.ts'
import {createSystemOpsFn} from '#/db/ops/_create-ops-fn.ts'
import {extractPgCode, isRollbackSafePgError} from '#/db/ops/_extract-pg-error.ts'
import {retryTransientDb} from '#/db/ops/_retry.ts'

/**
 * Rows handled per transaction/statement. Bounds each batch so a daily run
 * cannot grow a transaction (or its `RETURNING` buffer) with the backlog size,
 * the same convention as the other retention jobs.
 */
const RETENTION_BATCH_SIZE = 500

const _scrubExpiredRecoveryAnchors = Effect.fn('scrubExpiredRecoveryAnchors')(function* ({
	retentionWindow = RECOVERY_ANCHOR_RETENTION_WINDOW,
}: {
	retentionWindow?: string
}) {
	let archivedCount = 0
	let activeRemaining = true

	while (activeRemaining) {
		const archivedRows = yield* recoveriesCascades
			.archiveManyExpiredByCutoff({
				cutoff: retentionWindow,
				limit: RETENTION_BATCH_SIZE,
			})
			.pipe(
				/**
				 * Retry a raced batch in a fresh transaction: ArchiveCountMismatch is a
				 * concurrent archive, 23503 a parent removed mid-batch, and
				 * rollback-guaranteed Postgres errors are retryable. A persistently
				 * raced batch stops this run; the next daily run resumes from the
				 * backlog.
				 */
				Effect.retry({
					times: 2,
					schedule: Schedule.exponential('100 millis', 2).pipe(Schedule.jittered),
					while: (error) =>
						Schema.is(ArchiveCountMismatchError)(error) ||
						isRollbackSafePgError(error) ||
						(Schema.is(EffectDrizzleQueryError)(error) && extractPgCode(error) === '23503'),
				}),
				Effect.catchTags({
					// No expired rows remain (normal end when the batch was short); stop
					// this run after a raced batch exhausted its retries.
					ArchiveNotFoundError: () => Effect.succeed([]),
					ArchiveCountMismatchError: () => Effect.succeed([]),
					EffectDrizzleQueryError: (error) =>
						extractPgCode(error) === '23503' ? Effect.succeed([]) : Effect.fail(error),
				}),
			)

		archivedCount += archivedRows.length
		/** A short batch means nothing past the cutoff remains active */
		activeRemaining = archivedRows.length === RETENTION_BATCH_SIZE
	}

	let scrubbedCount = 0
	let archivedRemaining = true

	while (archivedRemaining) {
		const scrubbedRows = yield* recoveriesQueries
			.scrubArchivedByCutoff({cutoff: retentionWindow, limit: RETENTION_BATCH_SIZE})
			.pipe(retryTransientDb)

		scrubbedCount += scrubbedRows.length
		/** A short batch means nothing past the cutoff still holds an address */
		archivedRemaining = scrubbedRows.length === RETENTION_BATCH_SIZE
	}

	return {archivedCount, scrubbedCount}
})

/**
 * Erases the old address from expired recovery anchors after
 * {@link RECOVERY_ANCHOR_RETENTION_WINDOW}: active anchors past the cutoff are
 * archived with `anchorEmail` nulled and removed from active, then archived
 * anchor emails past the cutoff are scrubbed. The audit row (user links,
 * window, attempts, lifecycle timestamps) remains.
 *
 * Triggered by the daily cron on Cloudflare Workers (see the `scheduled` handler in src/server.ts)
 * or run directly on other platforms (see src/scripts/scrub-expired-recovery-anchors.ts).
 */
export const scrubExpiredRecoveryAnchors = createSystemOpsFn({
	fn: _scrubExpiredRecoveryAnchors,
	label: 'SYSTEM_SCRUB_EXPIRED_RECOVERY_ANCHORS',
})
