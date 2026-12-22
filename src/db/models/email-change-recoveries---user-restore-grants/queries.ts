import {sql} from 'drizzle-orm'

import {createQueryFn} from '#/db/helpers/query-fns.ts'
import {archiveTable as emailChangeRecoveriesArchive} from '#/db/models/email-change-recoveries/schemas.ts'
import {RESTORE_CODE_EXPIRATION, RESTORE_WINDOW} from '#/db/models/user-restore-grants/consts.ts'
import {activeTable as restoreGrants} from '#/db/models/user-restore-grants/schemas.ts'

import {OpenRemovalGrants} from './validations.ts'

/**
 * Writes the removal’s restore grants in one final statement: the current
 * address always, plus the recovery anchor only when that anchor was archived
 * by this removal and its window is still live at this write. The optional
 * ANCHOR row is conditioned in the insert itself, so an expired anchor produces
 * neither a grant nor a notice.
 */
export const openRemovalGrants = createQueryFn({
	vSchema: OpenRemovalGrants,
	query: (qx, {usersArchiveId, currentEmail, currentCodeHash, anchorCodeHash}) => {
		const at = sql`statement_timestamp()`

		return qx.execute<{
			id: string
			kind: 'CURRENT' | 'ANCHOR'
			email: string
			createdAt: Date
			windowExpiresAt: Date
		}>(
			sql`
				INSERT INTO ${restoreGrants} (
					users_archive_id,
					kind,
					email,
					code_hash,
					code_expires_at,
					window_expires_at,
					last_sent_at
				)
				SELECT
					${sql.param(usersArchiveId)}::bigint,
					'CURRENT'::restore_grant_kinds,
					${sql.param(currentEmail)}::text,
					${sql.param(currentCodeHash)}::text,
					${at} + ${RESTORE_CODE_EXPIRATION}::interval,
					${at} + ${RESTORE_WINDOW}::interval,
					${at}
				UNION ALL
				SELECT
					${sql.param(usersArchiveId)}::bigint,
					'ANCHOR'::restore_grant_kinds,
					archived.anchor_email,
					${sql.param(anchorCodeHash)}::text,
					LEAST(${at} + ${RESTORE_CODE_EXPIRATION}::interval, archived.window_expires_at),
					archived.window_expires_at,
					${at}
				FROM (
					SELECT
						anchor_email,
						window_expires_at
					FROM ${emailChangeRecoveriesArchive}
					WHERE ${sql.param(anchorCodeHash)}::text IS NOT NULL
						AND users_archive_id = ${sql.param(usersArchiveId)}::bigint
						AND archived_by_removal = true
						AND anchor_email IS NOT NULL
						AND window_expires_at IS NOT NULL
						AND window_expires_at > ${at}
					ORDER BY archive_id DESC
					LIMIT 1
				) AS archived
				RETURNING
					id,
					kind,
					email,
					created_at AS "createdAt",
					window_expires_at AS "windowExpiresAt"
			`,
			'objects',
		)
	},
})
