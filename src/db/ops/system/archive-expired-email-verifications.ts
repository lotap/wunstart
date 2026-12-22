import {Effect} from 'effect'

import * as emailVerificationsCascades from '#/db/models/email-verifications/cascades.ts'
import {EMAIL_VERIFICATION_RETENTION_WINDOW} from '#/db/models/email-verifications/consts.ts'
import {createSystemOpsFn} from '#/db/ops/_create-ops-fn.ts'

import {runArchiveRetentionBatches} from './_archive-retention.ts'

/**
 * Rows archived per transaction. Bounds the transaction and `RETURNING`
 * buffer, so a daily run cannot grow with the backlog size; the same
 * convention as the other retention jobs.
 */
const RETENTION_BATCH_SIZE = 500

const _archiveExpiredEmailVerifications = Effect.fn('archiveExpiredEmailVerifications')(function* ({
	retentionWindow = EMAIL_VERIFICATION_RETENTION_WINDOW,
}: {
	retentionWindow?: string
}) {
	const archivedCount = yield* runArchiveRetentionBatches({
		batchSize: RETENTION_BATCH_SIZE,
		archiveBatch: (limit) =>
			emailVerificationsCascades.archiveManyExpiredByCutoff({
				cutoff: retentionWindow,
				limit,
			}),
	})

	return {archivedCount}
})

/**
 * Archives expired `email_verifications` rows past
 * {@link EMAIL_VERIFICATION_RETENTION_WINDOW}, in batches, so abandoned or
 * exhausted verification intents do not accumulate in the active table.
 *
 * Triggered by the daily cron on Cloudflare Workers (see the `scheduled` handler in src/server.ts)
 * or run directly on other platforms (see src/scripts/archive-expired-email-verifications.ts).
 */
export const archiveExpiredEmailVerifications = createSystemOpsFn({
	fn: _archiveExpiredEmailVerifications,
	label: 'SYSTEM_ARCHIVE_EXPIRED_EMAIL_VERIFICATIONS',
})
