import {sql} from 'drizzle-orm'
import {
	bigint,
	boolean,
	index,
	smallint,
	text,
	timestamp,
	uniqueIndex,
	uuid,
} from 'drizzle-orm/pg-core'

import {ARCHIVE_ID_CONFIG, TIMESTAMPTZ_CONFIG} from '#/db/helpers/column-config.ts'
import {createActiveTable, createArchiveTable} from '#/db/helpers/table-fns.ts'
import {activeTable as users, archiveTable as usersArchive} from '#/db/models/users/schemas.ts'

export const tableName = 'email_change_recoveries'

/**
 * One active recovery anchor per User. The anchor is the address the account
 * had before its first forward email change in the window; it is never the
 * address a change added.
 */
export const activeTable = createActiveTable(
	tableName,
	{
		userId: uuid()
			.notNull()
			.references(() => users.id),
		anchorEmail: text().notNull(),
		codeHash: text().notNull(),
		codeExpiresAt: timestamp(TIMESTAMPTZ_CONFIG).notNull(),
		windowExpiresAt: timestamp(TIMESTAMPTZ_CONFIG).notNull(),
		/** Verification reservations; audit only, because a wrong guess never retires the anchor */
		attempts: smallint().notNull().default(0),
		lastSentAt: timestamp(TIMESTAMPTZ_CONFIG).notNull().defaultNow(),
	},
	(t) => [
		uniqueIndex(`${tableName}_user_unique`).on(t.userId),
		/**
		 * The signed-out recovery page looks up every anchor for the submitted
		 * address, so it cannot assume one row per address: the address may have
		 * been re-registered during another account’s window.
		 */
		index(`${tableName}_anchor_email_lower_idx`).on(sql`lower(${t.anchorEmail})`),
		/** Retention sweep selects expired active anchors by window_expires_at (`selectExpiredByCutoff`). */
		index().on(t.windowExpiresAt),
	],
)

/**
 * The email-change recovery archive table. It keeps the anchor’s lifecycle for
 * audit but not `codeHash` or `codeExpiresAt`: a dead code is credential
 * material with no remaining reader.
 */
export const archiveTable = createArchiveTable(
	`${tableName}_archive`,
	{
		userId: uuid().references(() => users.id),
		usersArchiveId: bigint(ARCHIVE_ID_CONFIG).references(() => usersArchive.archiveId),
		anchorEmail: text(), // nullable so PII can be erased while keeping the record
		windowExpiresAt: timestamp(TIMESTAMPTZ_CONFIG),
		attempts: smallint(),
		lastSentAt: timestamp(TIMESTAMPTZ_CONFIG),
		/** True only for an active anchor archived by account removal; restore re-arms only these. */
		archivedByRemoval: boolean().notNull().default(false),
	},
	(t) => [
		/** The users removal sweep links earlier archived anchors by userId. */
		index().on(t.userId),
		/**
		 * The restore-side live-anchor lookup filters by the removed User before
		 * taking the newest archive row.
		 */
		index().on(t.usersArchiveId),
		/** Retention sweep scrubs archived anchor emails by window_expires_at (`scrubArchivedByCutoff`). */
		index().on(t.windowExpiresAt),
	],
)
