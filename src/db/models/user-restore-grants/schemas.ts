import {bigint, index, pgEnum, text, timestamp, uniqueIndex} from 'drizzle-orm/pg-core'

import {ARCHIVE_ID_CONFIG, TIMESTAMPTZ_CONFIG} from '#/db/helpers/column-config.ts'
import {createActiveTable} from '#/db/helpers/table-fns.ts'
import {archiveTable as usersArchive} from '#/db/models/users/schemas.ts'

export const tableName = 'user_restore_grants'

/** Address a removal notice targeted: the current address or the recovery anchor. */
export const restoreGrantKinds = pgEnum('restore_grant_kinds', ['CURRENT', 'ANCHOR'])

export type RestoreGrantKind = (typeof restoreGrantKinds.enumValues)[number]

/**
 * Expiring restore capability: public row id plus emailed code. No archive twin;
 * closed rows are swept after the retention window.
 */
export const activeTable = createActiveTable(
	tableName,
	{
		usersArchiveId: bigint(ARCHIVE_ID_CONFIG)
			.notNull()
			.references(() => usersArchive.archiveId),
		kind: restoreGrantKinds().notNull(),
		/** Lowercased by the email validator on decode; the column has no such constraint */
		email: text().notNull(),
		codeHash: text().notNull(),
		codeExpiresAt: timestamp(TIMESTAMPTZ_CONFIG).notNull(),
		lastSentAt: timestamp(TIMESTAMPTZ_CONFIG).notNull().defaultNow(),
		/** CURRENT: removal + RESTORE_WINDOW; ANCHOR: original archived anchor deadline (never extended by removal) */
		windowExpiresAt: timestamp(TIMESTAMPTZ_CONFIG).notNull(),
		restoredAt: timestamp(TIMESTAMPTZ_CONFIG),
	},
	(t) => [
		uniqueIndex(`${tableName}_users_archive_kind_unique`).on(t.usersArchiveId, t.kind),
		/** The retention purge scans by window_expires_at (`deleteByCutoff`). */
		index().on(t.windowExpiresAt),
	],
)
