import {sql} from 'drizzle-orm'
import {bigint, check, cidr, index, text, timestamp, unique, uuid} from 'drizzle-orm/pg-core'

import {ARCHIVE_ID_CONFIG, TIMESTAMPTZ_CONFIG} from '#/db/helpers/column-config.ts'
import {rawSqlNowPlusInterval} from '#/db/helpers/raw-sql.ts'
import {createActiveTable, createArchiveTable} from '#/db/helpers/table-fns.ts'
import {banScopes} from '#/db/models/activities---bans/schemas.ts'
import {activeTable as anons, archiveTable as anonsArchive} from '#/db/models/anons/schemas.ts'
import {activeTable as users, archiveTable as usersArchive} from '#/db/models/users/schemas.ts'

import {PENALTY_INTERVAL_INITIAL} from './consts.ts'

export const tableName = 'bans'

/** Columns with identical definitions in the active and archive tables */
const baseCols = {
	scope: banScopes().notNull(),
	/**
	 * The banned network, and the scope's target column. The exact address that
	 * triggered the ban lives on the linked activities, not here
	 */
	ipNetwork: cidr(),
	failedCredential: text(),
	// Arrays over join tables for query efficiency (containment joins and ANY()
	// filters). No FK constraints, because Postgres doesn't support FKs on array types.
	activityIds: uuid().notNull().array(),
	activitiesArchiveIds: bigint(ARCHIVE_ID_CONFIG).notNull().array(),
	anonId: uuid().references(() => anons.id),
	anonsArchiveId: bigint(ARCHIVE_ID_CONFIG).references(() => anonsArchive.archiveId),
	userId: uuid().references(() => users.id),
	usersArchiveId: bigint(ARCHIVE_ID_CONFIG).references(() => usersArchive.archiveId),
	/**
	 * Stored scope weight: the creating window’s total plus later extensions.
	 * Only a denial refusal (`RateLimitError` or `AuthAttemptAllowanceError`)
	 * that creates the ban excludes its own triggering weight; other logged
	 * activities include theirs.
	 */
	totalWeight: bigint(ARCHIVE_ID_CONFIG).notNull().default(BigInt(0)),
}

export const activeTable = createActiveTable(
	tableName,
	{
		...baseCols,
		expiresAt: timestamp(TIMESTAMPTZ_CONFIG).default(
			rawSqlNowPlusInterval(PENALTY_INTERVAL_INITIAL),
		),
	},
	(table) => [
		index().on(table.expiresAt),
		/**
		 * Containment joins (@> ARRAY[id]) scan this array on both twins. See
		 * updateBansForArchivedActivities and archiveUpdateBansForArchivedActivities
		 */
		index().using('gin', table.activityIds),
		/**
		 * One partial index per target column, mirroring the ban pre-check's
		 * active-ban arms (`WHERE col = $x AND expires_at > evaluation time`; expiry is
		 * exclusive, so equality is expired). Partial on
		 * the non-null guard so NULL-heavy rows skip maintenance entirely, and
		 * single-column on purpose: the composite unique key includes scope, so
		 * it guarantees one row per (scope, target), not per target alone. A
		 * target-only arm can return multiple rows across scopes (for example a
		 * repointed `USER` ban and an `ARCHIVED_USER` ban both carry `usersArchiveId`),
		 * so consumers key results by scope; each matched row still takes one heap
		 * fetch for expiry filtering.
		 *
		 * Bans are usually a handful of rows (sequential scans win), but a
		 * distributed attack can create tens of thousands of distinct-target bans
		 * at once. These indexes fence off that cliff at near-zero write cost,
		 * since only threshold crossings insert here
		 */
		index()
			.on(table.ipNetwork)
			.where(sql`${table.ipNetwork} is not null`),
		index()
			.on(table.failedCredential)
			.where(sql`${table.failedCredential} is not null`),
		index()
			.on(table.userId)
			.where(sql`${table.userId} is not null`),
		index()
			.on(table.anonId)
			.where(sql`${table.anonId} is not null`),
		index()
			.on(table.usersArchiveId)
			.where(sql`${table.usersArchiveId} is not null`),
		index()
			.on(table.anonsArchiveId)
			.where(sql`${table.anonsArchiveId} is not null`),
		/**
		 * One ban row per (scope, target), expired rows included. NULLS NOT
		 * DISTINCT makes the always-null target columns compare equal. Without it
		 * a composite UNIQUE never fires (NULLs are distinct by default and every
		 * ban row has exactly one non-null target). This constraint is the ON
		 * CONFLICT arbiter for concurrent inserts and expired-row reuse: see
		 * insertOrMergeMany in ./queries.ts
		 */
		unique(`${tableName}_scope_target_unique`)
			.on(
				table.scope,
				table.ipNetwork,
				table.failedCredential,
				table.userId,
				table.anonId,
				table.usersArchiveId,
				table.anonsArchiveId,
			)
			.nullsNotDistinct(),
		/** Every ban targets exactly one subject (the scope's target column) */
		check(
			`${tableName}_single_target_check`,
			sql`num_nonnulls(${table.ipNetwork}, ${table.failedCredential}, ${table.userId}, ${table.anonId}, ${table.usersArchiveId}, ${table.anonsArchiveId}) = 1`,
		),
	],
)

export const archiveTable = createArchiveTable(
	`${tableName}_archive`,
	{
		...baseCols,
		expiresAt: timestamp(TIMESTAMPTZ_CONFIG),
	},
	/**
	 * Primes the same containment join as the active twin’s GIN index: retention
	 * re-points archived bans too (a merged-away ban keeps its own evidence), so
	 * both twins scan activityIds. Live-target indexes cover removal cascades.
	 */
	(table) => [
		index().using('gin', table.activityIds),
		index().on(table.userId),
		index().on(table.anonId),
	],
)
