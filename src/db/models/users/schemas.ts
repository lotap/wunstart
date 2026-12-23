import {sql} from 'drizzle-orm'
import {index, integer, text, uniqueIndex} from 'drizzle-orm/pg-core'

import {createActiveTable, createArchiveTable} from '#/db/helpers/table-fns.ts'

export const tableName = 'users'

/** Name of the unique index that makes lower(email) authoritative for account identity. */
export const emailLowerUniqueIndex = `${tableName}_email_lower_unique`

/** The active users table */
export const activeTable = createActiveTable(
	tableName,
	{
		email: text().notNull(),
		passwordHash: text(),
		/**
		 * Auth state generation. Credential ops capture it before verifying and
		 * `createSession` re-checks it under a row lock, so a session cannot be
		 * inserted after a revocation or auth-state change bumped it.
		 */
		authGeneration: integer().notNull().default(0),
	},
	(t) => [uniqueIndex(emailLowerUniqueIndex).on(sql`lower(${t.email})`)],
)

/** The users archive table. Preserves relations while keeping the users table small and efficient */
export const archiveTable = createArchiveTable(
	`${tableName}_archive`,
	{
		email: text(), // nullable so PII can be erased while maintaining a record
		/** Preserved at archival so a restore advances past pre-removal credential proofs. */
		authGeneration: integer().notNull().default(0),
	},
	(t) => [
		/** Moved-target resolution selects the newest archive row by active id. */
		index().on(t.id, t.archiveId),
	],
)
