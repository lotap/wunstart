import {inArray} from 'drizzle-orm'
import {Effect} from 'effect'

import {ArchiveCountMismatchError} from '#/db/helpers/archive-fns.ts'
import type {Tx} from '#/db/helpers/types.ts'

import * as queries from './queries.ts'
import {activeTable, archiveTable} from './schemas.ts'

/**
 * Moves an archived activity batch's scope attribution into its archive twin.
 * The parent archive remains index-aligned by activity id → archive id; the
 * active attribution delete is count-checked so a concurrent attribution write
 * rolls back instead of leaving a duplicate.
 */
export const archiveScopesForActivities = Effect.fn('archiveScopesForActivities')(function* (
	{activityIds, archiveIds}: {activityIds: string[]; archiveIds: bigint[]},
	tx: Tx,
) {
	if (activityIds.length === 0) return

	const archiveIdByActivityId = new Map(activityIds.map((id, index) => [id, archiveIds[index]]))

	const rows = yield* tx
		.select()
		.from(activeTable)
		.where(inArray(activeTable.activityId, activityIds))
		.for('update')

	if (rows.length === 0) return

	const archivedRows: Array<typeof archiveTable.$inferInsert> = []

	for (const row of rows) {
		const activitiesArchiveId = archiveIdByActivityId.get(row.activityId)

		if (activitiesArchiveId === undefined)
			return yield* Effect.die(new Error('Problem resolving activity archive id'))

		archivedRows.push({
			id: row.id,
			createdAt: row.createdAt,
			updatedAt: row.updatedAt,
			activitiesArchiveId,
			scope: row.scope,
		})
	}

	yield* tx.insert(archiveTable).values(archivedRows)

	const deleted = yield* tx
		.delete(activeTable)
		.where(inArray(activeTable.activityId, activityIds))
		.returning({id: activeTable.id})

	if (deleted.length !== rows.length)
		return yield* new ArchiveCountMismatchError({
			message: `ACTIVITY SCOPE ARCHIVE ERROR: ROW COUNT MISMATCH: selected ${rows.length}, deleted ${deleted.length}`,
		})
})

/**
 * Re-points active and archive ban evidence for one archived activity batch:
 * lock matched rows in id order first, then run each fresh update statement
 * that recomputes its matched removals/additions after any lock wait.
 */
export const archiveBanReferencesForActivities = Effect.fn('archiveBanReferencesForActivities')(
	function* ({activityIds, archiveIds}: {activityIds: string[]; archiveIds: bigint[]}, tx: Tx) {
		const input = {activityIds, archiveIds}

		yield* queries.lockBansForArchivedActivities(input, tx)
		yield* queries.updateBansForArchivedActivities(input, tx)
		yield* queries.lockArchiveBansForArchivedActivities(input, tx)
		yield* queries.archiveUpdateBansForArchivedActivities(input, tx)
	},
)
