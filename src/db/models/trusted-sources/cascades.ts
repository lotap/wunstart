import {createArchiveFn, createArchiveManyFn} from '#/db/helpers/archive-fns.ts'

import * as queries from './queries.ts'
import {activeTable, archiveTable} from './schemas.ts'

export const archiveByUser = createArchiveFn({
	selectFn: queries.selectByUser,
	selectBy: 'userId',
	activeTable,
	archiveTable,
})

/** Archives one recording transaction's expired and over-cap rows by User. */
export const archiveManyExpiredAndExcessByUser = createArchiveManyFn({
	selectFn: queries.selectExpiredAndExcessByUser,
	activeTable,
	archiveTable,
})
