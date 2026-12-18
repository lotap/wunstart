import {createArchiveManyFn} from '#/db/helpers/archive-fns.ts'
import * as activitiesBansCascades from '#/db/models/activities---bans/cascades.ts'
import * as activitiesBansQueries from '#/db/models/activities---bans/queries.ts'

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
	cascades: (tx, rows, archiveIds) => [
		// createArchiveManyFn keeps rows and archiveIds index-aligned (confirmed at insert time)
		activitiesBansCascades.archiveScopesForActivities(
			{
				activityIds: rows.map((row) => row.id),
				archiveIds,
			},
			tx,
		),
		activitiesBansQueries.updateBansForArchivedActivities(
			{
				activityIds: rows.map((row) => row.id),
				archiveIds,
			},
			tx,
		),
		// Archived bans can reference the same activities (for example a merged-away
		// ban), so retention keeps both the active and archive twins aligned.
		activitiesBansQueries.archiveUpdateBansForArchivedActivities(
			{
				activityIds: rows.map((row) => row.id),
				archiveIds,
			},
			tx,
		),
	],
})
