import {createArchiveFn} from '#/db/helpers/archive-fns.ts'

import * as queries from './queries.ts'
import {activeTable, archiveTable} from './schemas.ts'

/**
 * Standard active→archive cascade for bans. Used when a User restore merges away
 * an ARCHIVED_USER ban: the surviving ban carries the union, while this cascade
 * keeps the merged-away row's pre-merge evidence in the archive twin.
 */
export const archive = createArchiveFn({
	selectFn: queries.select,
	activeTable,
	archiveTable,
})
