import {bigint, pgEnum, text, timestamp, uniqueIndex, varchar} from 'drizzle-orm/pg-core'

import {ARCHIVE_ID_CONFIG, TIMESTAMPTZ_CONFIG} from '#/db/helpers/column-config.ts'
import {createActiveTable} from '#/db/helpers/table-fns.ts'
import {archiveTable as usersArchive} from '#/db/models/users/schemas.ts'

export const tableName = 'user_restore_grants'

/**
 * Which address a removal notice went to: the address the User had at
 * removal, or the recovery anchor it had before a forward email change. A
 * closed set by construction; a third address role would be a new kind.
 */
export const restoreGrantKinds = pgEnum('restore_grant_kinds', ['CURRENT', 'ANCHOR'])

/**
 * One expiring restore capability per address and removed User. The row id
 * is the public link handle; the emailed code is its proof.
 *
 * A grant is a capability, not a fact: it has no archive twin. A closed row
 * stays for the link's terminal state (already restored or expired), and the
 * permanent record is the user archive plus the removal activity. There is no
 * attempt counter because the auth attempt allowance bounds hashing and every
 * guess is an activity. `windowExpiresAt` is stored so the deadline carried by
 * the notice cannot move after the fact.
 */
export const activeTable = createActiveTable(
	tableName,
	{
		usersArchiveId: bigint(ARCHIVE_ID_CONFIG)
			.notNull()
			.references(() => usersArchive.archiveId),
		kind: restoreGrantKinds().notNull(),
		/** Lowercased by the email validator on decode; the column has no such constraint */
		email: varchar({length: 254}).notNull(),
		codeHash: text().notNull(),
		codeExpiresAt: timestamp(TIMESTAMPTZ_CONFIG).notNull(),
		lastSentAt: timestamp(TIMESTAMPTZ_CONFIG).notNull().defaultNow(),
		/** Removal + the restore window, stored so the notice deadline is fixed */
		windowExpiresAt: timestamp(TIMESTAMPTZ_CONFIG).notNull(),
		restoredAt: timestamp(TIMESTAMPTZ_CONFIG),
	},
	(t) => [uniqueIndex(`${tableName}_users_archive_kind_unique`).on(t.usersArchiveId, t.kind)],
)
