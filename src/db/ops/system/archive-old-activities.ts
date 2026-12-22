import {Effect} from 'effect'

import {archiveManyOldByCutoff} from '#/db/models/activities/cascades.ts'
import {ACTIVITIES_RETENTION_WINDOW} from '#/db/models/activities/consts.ts'
import {createSystemOpsFn} from '#/db/ops/_create-ops-fn.ts'

import {runArchiveRetentionBatches} from './_archive-retention.ts'

/**
 * Rows archived per transaction. Bounds the select, archive insert, ban cascade
 * update, and delete of each batch so one run cannot grow a transaction (or its
 * memory footprint) with the backlog size.
 */
const ARCHIVE_BATCH_SIZE = 500

const _archiveOldActivities = Effect.fn('archiveOldActivities')(function* ({
	retentionWindow = ACTIVITIES_RETENTION_WINDOW,
}: {
	retentionWindow?: string
}) {
	const archivedCount = yield* runArchiveRetentionBatches({
		batchSize: ARCHIVE_BATCH_SIZE,
		archiveBatch: (limit) => archiveManyOldByCutoff({cutoff: retentionWindow, limit}),
	})

	return {archivedCount}
})

/**
 * Archives activities older than the given retention window, in batches of
 * {@link ARCHIVE_BATCH_SIZE} rows (one transaction per batch).
 *
 * Triggered by the daily cron on Cloudflare Workers (see the `scheduled` handler in src/server.ts)
 * or run directly on other platforms (see src/scripts/archive-old-activities.ts).
 */
export const archiveOldActivities = createSystemOpsFn({
	fn: _archiveOldActivities,
	label: 'SYSTEM_ARCHIVE_OLD_ACTIVITIES',
})
