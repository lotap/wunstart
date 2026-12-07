import {createArchiveFn} from '#/db/helpers/archive-fns.ts'

import * as queries from './queries.ts'
import {activeTable, archiveTable} from './schemas.ts'

export const archive = createArchiveFn({
	selectFn: queries.select,
	activeTable,
	archiveTable,
})

export const archiveByUser = createArchiveFn({
	selectFn: queries.selectByUser,
	selectBy: 'userId',
	activeTable,
	archiveTable,
})

/**
 * Removes expired anchors for one address. Recovery and resend call this on
 * access, so a window that ends while nobody is looking is cleaned up by the
 * next request that names the address.
 */
export const archiveExpiredByAnchorEmail = createArchiveFn({
	selectFn: queries.selectExpiredByAnchorEmail,
	selectBy: 'anchorEmail',
	activeTable,
	archiveTable,
})
