import {bigint, index, inet, smallint, text, timestamp, uuid} from 'drizzle-orm/pg-core'

import {ARCHIVE_ID_CONFIG, TIMESTAMPTZ_CONFIG} from '#/db/helpers/column-config.ts'
import {rawSqlNowPlusInterval} from '#/db/helpers/raw-sql.ts'
import {createActiveTable, createArchiveTable} from '#/db/helpers/table-fns.ts'
import {activeTable as users, archiveTable as usersArchive} from '#/db/models/users/schemas.ts'

import {SESSION_EXPIRATION_DAYS} from './consts.ts'

export const tableName = 'sessions'

/** Columns with identical definitions in the active and archive tables */
const baseCols = {
	ipAddresses: inet().notNull().array().notNull(),
	userAgents: text().notNull().array().notNull(),
	countries: text().notNull().array().notNull(),
	cities: text().notNull().array().notNull(),
	regions: text().notNull().array().notNull(),
	refreshGeneration: smallint().notNull().default(0),
}

/** The active sessions table */
export const activeTable = createActiveTable(
	tableName,
	{
		...baseCols,
		userId: uuid()
			.notNull()
			.references(() => users.id),
		nonceHash: text().notNull(),
		/**
		 * This is the sliding expiry; the absolute cap is derived from `createdAt`
		 * in the session queries, not stored here.
		 */
		expiresAt: timestamp(TIMESTAMPTZ_CONFIG)
			.notNull()
			.default(rawSqlNowPlusInterval(`${SESSION_EXPIRATION_DAYS} days`)),
		graceExpiresAt: timestamp(TIMESTAMPTZ_CONFIG),
		graceToken: text(),
		revokedAt: timestamp(TIMESTAMPTZ_CONFIG),
	},
	(t) => [
		/** Live session listing and archival cascades filter by User; listing orders newest-first. */
		index().on(t.userId, t.createdAt),
	],
)

/** The sessions archive table. */
export const archiveTable = createArchiveTable(
	`${tableName}_archive`,
	{
		...baseCols,
		userId: uuid().references(() => users.id),
		usersArchiveId: bigint(ARCHIVE_ID_CONFIG).references(() => usersArchive.archiveId),
		expiresAt: timestamp(TIMESTAMPTZ_CONFIG).notNull(),
	},
	(t) => [
		/** Account removal re-points archived sessions by User. */
		index().on(t.userId),
	],
)
