import {createArchiveManyFn} from '#/db/helpers/archive-fns.ts'
import * as activitiesBansCascades from '#/db/models/activities---bans/cascades.ts'

import * as queries from './queries.ts'
import {activeTable, archiveTable} from './schemas.ts'

/**
 * Archives every activity older than the given cutoff in one transaction, handles related cascades,
 * and removes them from activities. Used by the archive cron job (see archiveOldActivities)
 */
export const archiveManyOldByCutoff = createArchiveManyFn({
	selectFn: queries.selectFromOldByCutoff,
	activeTable,
	archiveTable,
	cascades: (tx, rows, archiveIds) => {
		const input = {activityIds: rows.map((row) => row.id), archiveIds}

		return [
			// createArchiveManyFn keeps rows and archiveIds index-aligned (confirmed at insert time)
			activitiesBansCascades.archiveScopesForActivities(input, tx),
			activitiesBansCascades.archiveBanReferencesForActivities(input, tx),
		]
	},
})
