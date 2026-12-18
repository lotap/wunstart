import {index, integer, pgEnum, primaryKey, snakeCase, text, timestamp} from 'drizzle-orm/pg-core'

import {TIMESTAMPTZ_CONFIG} from '#/db/helpers/column-config.ts'

export const tableName = 'auth_attempts'

/**
 * What an auth attempt row's target identifies: the client network, the credential the
 * presentation claimed, or the signed-in account presenting a credential. A closed set by
 * construction — a new dimension is a new keying decision, not a value to append
 */
export const attemptScopes = pgEnum('attempt_scopes', ['CREDENTIAL', 'NETWORK', 'ACCOUNT'])

/**
 * Fixed-window auth attempt rows, upserted before any hashing.
 *
 * The row is the whole state: a caller-declared composite key and a mutable
 * count, so there is no surrogate `id`, no created/updated timestamps, and no
 * archive twin. Rows reset lazily when their window expires and are swept by
 * the daily cron, so a delete path would have nothing to audit.
 */
export const activeTable = snakeCase.table(
	tableName,
	{
		scope: attemptScopes().notNull(),
		/**
		 * The network CIDR, the email the presentation claimed (lowercased by the
		 * email validator on decode), or the signed-in user id for ACCOUNT
		 */
		target: text().notNull(),
		windowStart: timestamp(TIMESTAMPTZ_CONFIG).notNull().defaultNow(),
		count: integer().notNull().default(0),
	},
	(t) => [
		primaryKey({columns: [t.scope, t.target]}),
		/** The sweep's only predicate */
		index().on(t.windowStart),
	],
)
