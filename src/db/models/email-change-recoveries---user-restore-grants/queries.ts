import {and, eq, sql} from 'drizzle-orm'

import {createPreparedQuery} from '#/db/helpers/query-fns.ts'
import {archiveTable as emailChangeRecoveriesArchive} from '#/db/models/email-change-recoveries/schemas.ts'
import {activeTable as restoreGrants} from '#/db/models/user-restore-grants/schemas.ts'

import {ByUsersArchiveId} from './validations.ts'

/**
 * Removes an ANCHOR restore grant unless the removal-archived recovery anchor
 * is still inside its window at this DELETE statement’s execution time. The
 * removal op inserts the candidate grant first, so a delay after the earlier
 * live-anchor read leaves no open ANCHOR grant at transaction end.
 */
export const deleteAnchorGrantUnlessLive = createPreparedQuery({
	vSchema: ByUsersArchiveId,
	stmtFn: (qx) =>
		qx
			.delete(restoreGrants)
			.where(
				and(
					eq(restoreGrants.usersArchiveId, sql.placeholder('usersArchiveId')),
					eq(restoreGrants.kind, 'ANCHOR'),
					sql`NOT EXISTS (
						SELECT 1
						FROM ${emailChangeRecoveriesArchive}
						WHERE ${emailChangeRecoveriesArchive.usersArchiveId} = ${restoreGrants.usersArchiveId}
							AND ${emailChangeRecoveriesArchive.archivedByRemoval} = true
							AND ${emailChangeRecoveriesArchive.anchorEmail} IS NOT NULL
							AND ${emailChangeRecoveriesArchive.windowExpiresAt} IS NOT NULL
							AND ${emailChangeRecoveriesArchive.windowExpiresAt} > clock_timestamp()
					)`,
				),
			)
			.returning({id: restoreGrants.id})
			.prepare('email_change_recoveries_user_restore_grants_delete_anchor_grant_unless_live'),
})
