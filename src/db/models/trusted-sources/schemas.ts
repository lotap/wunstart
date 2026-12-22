import {sql} from 'drizzle-orm'
import {bigint, check, cidr, index, text, timestamp, unique, uuid} from 'drizzle-orm/pg-core'

import {ARCHIVE_ID_CONFIG, TIMESTAMPTZ_CONFIG} from '#/db/helpers/column-config.ts'
import {createActiveTable, createArchiveTable} from '#/db/helpers/table-fns.ts'
import {activeTable as users, archiveTable as usersArchive} from '#/db/models/users/schemas.ts'

export const tableName = 'trusted_sources'

/** Columns with identical definitions in the active and archive tables */
const baseCols = {
	/**
	 * What the row's target identifies (`NETWORK` today; a future `DEVICE` kind
	 * adds its own target column and free-form kind value, the shape `bans` uses
	 * for one target column per scope).
	 */
	sourceKind: text().notNull(),
	/**
	 * Masked network key from `ipNetwork` (`/32` IPv4, `/64` IPv6), never a raw
	 * address. Null for kinds whose target is another column.
	 */
	network: cidr(),
}

/**
 * Account-level trusted sign-in sources: a network (later a device) previously
 * proven by a credential-backed sign-in for the User. An existing account may
 * use a live source to skip credential-specific bans and allowances, never
 * authentication. `createdAt` is when the source was first trusted.
 */
export const activeTable = createActiveTable(
	tableName,
	{
		...baseCols,
		userId: uuid()
			.notNull()
			.references(() => users.id),
		/** Last credential-backed success from this source; the trust window slides from it. */
		lastSeenAt: timestamp(TIMESTAMPTZ_CONFIG).notNull().defaultNow(),
		/** When the trust lapses unless another credential-backed success refreshes it. */
		expiresAt: timestamp(TIMESTAMPTZ_CONFIG).notNull(),
	},
	(t) => [
		/** One row per (userId, kind, target); also the lookup index. */
		unique(`${tableName}_user_kind_target_unique`)
			.on(t.userId, t.sourceKind, t.network)
			.nullsNotDistinct(),
		/** Every trusted source targets exactly one column. */
		check(`${tableName}_single_target_check`, sql`num_nonnulls(${t.network}) = 1`),
	],
)

/** The trusted_sources archive table. Preserves relations and trust history; no unique target constraint so past proofs can accumulate. */
export const archiveTable = createArchiveTable(
	`${tableName}_archive`,
	{
		...baseCols,
		userId: uuid().references(() => users.id),
		usersArchiveId: bigint(ARCHIVE_ID_CONFIG).references(() => usersArchive.archiveId),
		lastSeenAt: timestamp(TIMESTAMPTZ_CONFIG).notNull(),
		expiresAt: timestamp(TIMESTAMPTZ_CONFIG).notNull(),
	},
	(t) => [
		/** The users removal sweep links earlier archived sources by userId. */
		index().on(t.userId),
		/** Indexes the archive-owner link column for lookups by removed User archive row. */
		index().on(t.usersArchiveId),
	],
)
