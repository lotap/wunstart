import {sql} from 'drizzle-orm'
import {bigint, index, smallint, text, timestamp, uniqueIndex, uuid} from 'drizzle-orm/pg-core'

import {ARCHIVE_ID_CONFIG, TIMESTAMPTZ_CONFIG} from '#/db/helpers/column-config.ts'
import {rawSqlNowPlusInterval} from '#/db/helpers/raw-sql.ts'
import {createActiveTable, createArchiveTable} from '#/db/helpers/table-fns.ts'
import {activeTable as anons, archiveTable as anonsArchive} from '#/db/models/anons/schemas.ts'
import {activeTable as users, archiveTable as usersArchive} from '#/db/models/users/schemas.ts'

import {PASSCODE_EXPIRATION} from './consts.ts'

export const tableName = 'email_verifications'

/** Columns with identical definitions in the active and archive tables */
const baseCols = {
	anonId: uuid().references(() => anons.id),
	userId: uuid().references(() => users.id),
	/**
	 * Wrong guesses recorded against this row's passcode generation. A resend
	 * rotates the passcode and starts a new per-code budget; the cross-code
	 * bounds are the failure weight recorded in `activities` and, for
	 * unauthenticated presentations, the auth attempt allowance in
	 * `auth_attempts`. Archived rows keep their final value.
	 */
	attempts: smallint().notNull().default(0),
	email: text().notNull(),
}

/** The active email_verification table */
export const activeTable = createActiveTable(
	tableName,
	{
		...baseCols,
		passcodeHash: text().notNull(),
		expiresAt: timestamp(TIMESTAMPTZ_CONFIG)
			.notNull()
			.default(rawSqlNowPlusInterval(PASSCODE_EXPIRATION)),
	},
	(t) => [
		uniqueIndex('email_verifications_email_lower_anon_unique').on(sql`lower(${t.email})`, t.anonId),
		uniqueIndex('email_verifications_email_lower_user_unique').on(sql`lower(${t.email})`, t.userId),
		/** Retention sweep selects expired rows oldest-first. */
		index().on(t.expiresAt),
		/** Entity-keyed archival cascades filter by anonId or userId alone. */
		index().on(t.anonId),
		index().on(t.userId),
	],
)

/** The email_verification archive table. Preserves relations while keeping the active table small and efficient */
export const archiveTable = createArchiveTable(
	`${tableName}_archive`,
	{
		...baseCols,
		anonsArchiveId: bigint(ARCHIVE_ID_CONFIG).references(() => anonsArchive.archiveId),
		usersArchiveId: bigint(ARCHIVE_ID_CONFIG).references(() => usersArchive.archiveId),
		verifiedAt: timestamp(TIMESTAMPTZ_CONFIG),
	},
	(t) => [
		/** Sign-up marks the just-archived row verified by active id. */
		index().on(t.id),
		/** Removal cascades re-point archived rows by entity. */
		index().on(t.anonId),
		index().on(t.userId),
	],
)
