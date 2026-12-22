import {and, eq, getColumns, sql} from 'drizzle-orm'

import {createPreparedQuery} from '#/db/helpers/query-fns.ts'

import {TRUSTED_SOURCE_MAX_PER_USER, TRUSTED_SOURCE_WINDOW} from './consts.ts'
import {activeTable, tableName} from './schemas.ts'
import * as V from './validations.ts'

/// PRIMITIVES ///

const labelPrefix = tableName

const {id, userId, sourceKind, network, lastSeenAt, expiresAt} = getColumns(activeTable)

/// INSERT ///

/**
 * Records a network proof for the User, sliding the trust window from one
 * `statement_timestamp()` snapshot after any lock wait and keeping `createdAt`
 * at the first proof. The conflict update uses the same snapshot for
 * `lastSeenAt` and `expiresAt`, so trust timestamps cannot diverge, and never
 * moves either backward. Callers use `recordTrustedSource` inside the
 * credential-backed success transaction holding the User-row lock; refresh and
 * failures never reach this query.
 */
export const upsertNetwork = createPreparedQuery({
	vSchema: V.UpsertNetwork,
	stmtFn: (qx) => {
		const at = sql`statement_timestamp()`

		return qx
			.insert(activeTable)
			.values({
				userId: sql.placeholder('userId'),
				sourceKind: 'NETWORK',
				network: sql.placeholder('network'),
				lastSeenAt: at,
				expiresAt: sql`${at} + ${TRUSTED_SOURCE_WINDOW}::interval`,
			})
			.onConflictDoUpdate({
				target: [userId, sourceKind, network],
				set: {
					lastSeenAt: sql`GREATEST(${lastSeenAt}, ${at})`,
					expiresAt: sql`GREATEST(${expiresAt}, ${at} + ${TRUSTED_SOURCE_WINDOW}::interval)`,
				},
			})
			.returning({id})
			.prepare(`${labelPrefix}_upsert_network`)
	},
})

/// SELECT ///

export const selectByUser = createPreparedQuery({
	vSchema: V.ByUser,
	stmtFn: (qx) =>
		qx
			.select()
			.from(activeTable)
			.where(eq(userId, sql.placeholder('userId')))
			.prepare(`${labelPrefix}_select_by_user`),
})

/**
 * A User's expired rows and every row beyond the newest
 * `TRUSTED_SOURCE_MAX_PER_USER` by `lastSeenAt`, selected for archival inside
 * the recording transaction. `recordedSourceId` is the just-upserted row: it is excluded
 * from archival and prioritized in the cap ranking so it survives its own
 * transaction even on timestamp ties.
 */
export const selectExpiredAndExcessByUser = createPreparedQuery({
	vSchema: V.ByUserAndRecordedSourceId,
	stmtFn: (qx) =>
		qx
			.select()
			.from(activeTable)
			.where(
				and(
					eq(userId, sql.placeholder('userId')),
					sql`${id} <> ${sql.placeholder('recordedSourceId')}`,
					sql`(
						${expiresAt} <= clock_timestamp()
						OR ${id} NOT IN (
							SELECT ${id} FROM ${activeTable}
							WHERE ${userId} = ${sql.placeholder('userId')}
							ORDER BY
								CASE WHEN ${id} = ${sql.placeholder('recordedSourceId')} THEN 0 ELSE 1 END,
								${lastSeenAt} DESC,
								${id} DESC
							LIMIT ${TRUSTED_SOURCE_MAX_PER_USER}
						)
					)`,
				),
			)
			.prepare(`${labelPrefix}_select_expired_and_excess_by_user`),
})
