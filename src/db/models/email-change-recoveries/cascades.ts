import {inArray, sql} from 'drizzle-orm'

import {createArchiveFn, createArchiveManyFn} from '#/db/helpers/archive-fns.ts'

import * as queries from './queries.ts'
import {activeTable, archiveTable} from './schemas.ts'

export const archive = createArchiveFn({
	selectFn: queries.select,
	activeTable,
	archiveTable,
})

/**
 * Archives a verified anchor only while its window and code are still active
 * at the delete statement’s execution time. Later archive/passcode work can
 * wait on row locks past expiry; the guarded delete then matches fewer rows,
 * raises `ArchiveCountMismatchError`, and rolls the revert transaction back.
 */
export const archiveVerified = createArchiveFn({
	selectFn: queries.select,
	activeTable,
	archiveTable,
	deleteGuard: () => {
		const at = sql`statement_timestamp()`

		return sql`${activeTable.windowExpiresAt} > ${at} AND ${activeTable.codeExpiresAt} > ${at}`
	},
})

/**
 * Archives an anchor only while its window is live at the delete statement’s
 * execution time. The return-to-anchor clear uses this guard: if the window
 * closed after the post-lock read, the delete matches no row and the enclosing
 * transaction retries as the expired branch (archive and arm a new anchor)
 * instead of returning `cleared`.
 */
export const archiveLive = createArchiveFn({
	selectFn: queries.select,
	activeTable,
	archiveTable,
	deleteGuard: () => sql`${activeTable.windowExpiresAt} > statement_timestamp()`,
})

export const archiveByUser = createArchiveFn({
	selectFn: queries.selectByUserForUpdate,
	selectBy: 'userId',
	activeTable,
	archiveTable,
})

/**
 * Archives one retention batch of expired active anchors. The archive insert
 * copies the row, then the cascade nulls `anchorEmail` on those archive rows
 * inside the same transaction so the old address never survives the sweep.
 * `createArchiveManyFn` keeps rows and archive ids index-aligned.
 */
export const archiveManyExpiredByCutoff = createArchiveManyFn({
	selectFn: queries.selectExpiredByCutoff,
	activeTable,
	archiveTable,
	cascades: (tx, _rows, archiveIds) => [
		tx
			.update(archiveTable)
			.set({anchorEmail: null})
			.where(inArray(archiveTable.archiveId, archiveIds)),
	],
})
