import {Effect} from 'effect'

import {RESTORE_GRANT_RETENTION_WINDOW} from '#/db/models/user-restore-grants/consts.ts'
import * as restoreGrantsQueries from '#/db/models/user-restore-grants/queries.ts'
import {createSystemOpsFn} from '#/db/ops/_create-ops-fn.ts'
import {retryTransientDb} from '#/db/ops/_retry.ts'

/**
 * Rows deleted per statement. Bounds the transaction and the `RETURNING` buffer,
 * so a nightly run cannot grow with the backlog; the same convention as the
 * activity archive and auth-attempt purge.
 */
const PURGE_BATCH_SIZE = 500

const _purgeRestoreGrants = Effect.fn('purgeRestoreGrants')(function* () {
	let deletedCount = 0
	let remaining = true

	while (remaining) {
		const deletedRows = yield* restoreGrantsQueries
			.deleteByCutoff({cutoff: RESTORE_GRANT_RETENTION_WINDOW, limit: PURGE_BATCH_SIZE})
			.pipe(retryTransientDb)

		deletedCount += deletedRows.length
		/** A short batch means nothing past the cutoff remains */
		remaining = deletedRows.length === PURGE_BATCH_SIZE
	}

	return {deletedCount}
})

/**
 * Hard-deletes restore grants past {@link RESTORE_GRANT_RETENTION_WINDOW}
 * beyond their stored `windowExpiresAt`. A grant is an expiring capability, not
 * a fact, so it has no archive twin: the user archive and removal activity are
 * the permanent record. The daily cron keeps the table from accumulating rows
 * for every removal forever.
 */
export const purgeRestoreGrants = createSystemOpsFn({
	fn: _purgeRestoreGrants,
	label: 'SYSTEM_PURGE_RESTORE_GRANTS',
})
