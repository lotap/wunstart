import {bigint, pgEnum, uniqueIndex, uuid} from 'drizzle-orm/pg-core'

import {ARCHIVE_ID_CONFIG} from '#/db/helpers/column-config.ts'
import {createActiveTable, createArchiveTable} from '#/db/helpers/table-fns.ts'
import {
	activeTable as activities,
	archiveTable as activitiesArchive,
} from '#/db/models/activities/schemas.ts'

const attributedBanScopeValues = ['IP_ADDRESS', 'USER', 'ANON', 'FAILED_CREDENTIAL'] as const

/**
 * Ban-subject scopes an activity's weight may be attributed to.
 * An activity targeting `usersArchiveId` still stores `USER`; one targeting
 * `anonsArchiveId` stores `ANON`. Ban query arms map `ARCHIVED_USER` /
 * `ARCHIVED_ANON` ban scopes through those activity target columns.
 */
export const attributedBanScopes = pgEnum('attributed_ban_scopes', attributedBanScopeValues)

/** Ban target scopes: attributed scopes plus their mechanical archive twins. */
export const banScopes = pgEnum('ban_scopes', [
	...attributedBanScopeValues,
	'ARCHIVED_USER',
	'ARCHIVED_ANON',
] as const)

export const tableName = 'activity_ban_scopes'

/** Which attributed ban scopes count an activity's weight; one row per scope. */
export const activeTable = createActiveTable(
	tableName,
	{
		activityId: uuid()
			.notNull()
			.references(() => activities.id),
		scope: attributedBanScopes().notNull(),
	},
	(t) => [uniqueIndex(`${tableName}_activity_scope_unique`).on(t.activityId, t.scope)],
)

/** Archive twin of {@link activeTable}, retaining attribution for retained activity facts. */
export const archiveTable = createArchiveTable(`${tableName}_archive`, {
	activityId: uuid().references(() => activities.id),
	activitiesArchiveId: bigint(ARCHIVE_ID_CONFIG)
		.notNull()
		.references(() => activitiesArchive.archiveId),
	scope: attributedBanScopes().notNull(),
})
