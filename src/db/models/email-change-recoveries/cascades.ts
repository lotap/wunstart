import {inArray} from 'drizzle-orm'

import {createArchiveFn, createArchiveManyFn} from '#/db/helpers/archive-fns.ts'

import * as queries from './queries.ts'
import {activeTable, archiveTable} from './schemas.ts'

export const archive = createArchiveFn({
	selectFn: queries.select,
	activeTable,
	archiveTable,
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
