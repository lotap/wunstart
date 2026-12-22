import {and, desc, eq, getColumns, isNull, sql, type SQLWrapper} from 'drizzle-orm'

import {
	appendUniqueBoundedSql,
	createPreparedQuery,
	evaluatedAtParameter,
} from '#/db/helpers/query-fns.ts'

import {
	REFRESH_GRACE_SECONDS,
	SESSION_ABSOLUTE_EXPIRATION_DAYS,
	SESSION_EXPIRATION_DAYS,
} from './consts.ts'
import {activeTable, tableName} from './schemas.ts'
import * as V from './validations.ts'

/// PRIMITIVES ///

const labelPrefix = tableName

const sessionColumns = getColumns(activeTable)

const {
	id,
	userId,
	createdAt,
	ipAddresses,
	userAgents,
	countries,
	cities,
	regions,
	expiresAt,
	nonceHash,
	refreshGeneration,
	revokedAt,
} = sessionColumns

/**
 * Liveness guards compare against the caller’s captured evaluation time. Callers
 * lock the session row first, then capture `evaluatedAt` before this read/write; the
 * same `evaluatedAt` drives every guard and written expiry in that evaluation.
 */
const withinAbsoluteLifetimeAt = (evaluatedAt: SQLWrapper) =>
	SESSION_ABSOLUTE_EXPIRATION_DAYS === null
		? sql`true`
		: sql`${createdAt} + make_interval(days => ${SESSION_ABSOLUTE_EXPIRATION_DAYS}) > ${evaluatedAt}`

/** The rotation expiry, clamped to the absolute cap when configured. */
const rotatedExpiresAt = (evaluatedAt: SQLWrapper) =>
	SESSION_ABSOLUTE_EXPIRATION_DAYS === null
		? sql`${evaluatedAt} + make_interval(days => ${SESSION_EXPIRATION_DAYS}::int)`
		: sql`LEAST(${evaluatedAt} + make_interval(days => ${SESSION_EXPIRATION_DAYS}::int), ${createdAt} + make_interval(days => ${SESSION_ABSOLUTE_EXPIRATION_DAYS}))`

/// INSERT ///

/**
 * Inserts a session anchored to the caller’s captured evaluation time, after the
 * User-row lock wait: `createdAt` anchors the absolute cap and `expiresAt` the
 * sliding expiry, both derived from that one time.
 */
export const insert = createPreparedQuery({
	vSchema: V.Insert,
	stmtFn: (qx) => {
		const evaluatedAt = evaluatedAtParameter()

		return qx
			.insert(activeTable)
			.values({
				userId: sql.placeholder('userId'),
				createdAt: evaluatedAt,
				expiresAt: sql`${evaluatedAt} + make_interval(days => ${SESSION_EXPIRATION_DAYS}::int)`,
				ipAddresses: sql`ARRAY[${sql.placeholder('ipAddress')}::inet]`,
				userAgents: sql`ARRAY[${sql.placeholder('userAgent')}::text]`,
				countries: sql`ARRAY[${sql.placeholder('country')}::text]`,
				cities: sql.placeholder('cities'),
				regions: sql.placeholder('regions'),
				nonceHash: sql.placeholder('nonceHash'),
			})
			.returning({id, expiresAt, refreshGeneration})
			.prepare(`${labelPrefix}_insert`)
	},
})

/// SELECT ///

/**
 * Archive select by id. Locks the selected session row so a concurrent rotation
 * either commits before the select or waits and loses its CAS after the row is
 * archived and deleted, so the archive copy matches the deleted row.
 */
export const select = createPreparedQuery({
	vSchema: V.Select,
	stmtFn: (qx) =>
		qx
			.select()
			.from(activeTable)
			.where(eq(id, sql.placeholder('id')))
			.limit(1)
			.for('update')
			.prepare(`${labelPrefix}_select`),
})

/**
 * Archive select for one User’s sessions. Locks the selected rows so a
 * concurrent rotation either commits before the select or waits and loses its
 * CAS after the rows are archived and deleted, so the archive copies match the
 * deleted rows.
 */
export const selectByUser = createPreparedQuery({
	vSchema: V.ByUser,
	stmtFn: (qx) =>
		qx
			.select()
			.from(activeTable)
			.where(eq(userId, sql.placeholder('userId')))
			.for('update')
			.prepare(`${labelPrefix}_select_by_user`),
})

export const selectFromUnexpiredUnrevoked = createPreparedQuery({
	vSchema: V.SelectWithEvaluatedAt,
	stmtFn: (qx) => {
		const evaluatedAt = evaluatedAtParameter()

		return qx
			.select(sessionColumns)
			.from(activeTable)
			.where(
				and(
					eq(id, sql.placeholder('id')),
					sql`${expiresAt} > ${evaluatedAt}`,
					isNull(revokedAt),
					withinAbsoluteLifetimeAt(evaluatedAt),
				),
			)
			.limit(1)
			.prepare(`${labelPrefix}_select_from_unexpired_unrevoked`)
	},
})

/**
 * Locks one session row by primary key for the caller’s transaction, without
 * liveness predicates: PostgreSQL can evaluate a `FOR UPDATE` statement’s
 * expiry predicate before waiting on a concurrent row lock, so callers re-read
 * {@link selectFromUnexpiredUnrevoked} after the lock returns.
 */
export const lockForUpdate = createPreparedQuery({
	vSchema: V.Select,
	stmtFn: (qx) =>
		qx
			.select({id})
			.from(activeTable)
			.where(eq(id, sql.placeholder('id')))
			.limit(1)
			.for('update')
			.prepare(`${labelPrefix}_lock_for_update`),
})

/** Read-only list query; one statement snapshot, never a mutation evaluation. */
export const selectFromUnexpiredUnrevokedByUser = createPreparedQuery({
	vSchema: V.ByUser,
	stmtFn: (qx) => {
		const evaluatedAt = sql`statement_timestamp()`

		return qx
			.select({
				id,
				createdAt,
				ipAddresses,
				userAgents,
				countries,
				cities,
				regions,
			})
			.from(activeTable)
			.where(
				and(
					eq(userId, sql.placeholder('userId')),
					sql`${expiresAt} > ${evaluatedAt}`,
					isNull(revokedAt),
					withinAbsoluteLifetimeAt(evaluatedAt),
				),
			)
			.orderBy(desc(createdAt))
			.prepare(`${labelPrefix}_select_from_unexpired_unrevoked_by_user`)
	},
})

/// UPDATE ///

/**
 * Compare-and-swap rotation. Caller must first hold the row lock from
 * {@link lockForUpdate} and have captured `evaluatedAt` after that wait. Only
 * succeeds if the session is still on the expected generation/hash, not revoked,
 * and live at `evaluatedAt`; the written expiries derive from that same
 * `evaluatedAt`.
 */
export const rotate = createPreparedQuery({
	vSchema: V.Rotate,
	stmtFn: (qx) => {
		const evaluatedAt = evaluatedAtParameter()

		return qx
			.update(activeTable)
			.set({
				ipAddresses: appendUniqueBoundedSql(
					ipAddresses,
					sql`ARRAY[${sql.placeholder('ipAddress')}::inet]`,
				),
				userAgents: appendUniqueBoundedSql(
					userAgents,
					sql`ARRAY[${sql.placeholder('userAgent')}::text]`,
				),
				countries: appendUniqueBoundedSql(
					countries,
					sql`ARRAY[${sql.placeholder('country')}::text]`,
				),
				cities: appendUniqueBoundedSql(cities, sql`${sql.placeholder('newCities')}::text[]`),
				regions: appendUniqueBoundedSql(regions, sql`${sql.placeholder('newRegions')}::text[]`),
				nonceHash: sql`${sql.placeholder('nextNonceHash')}`,
				refreshGeneration: sql`${sql.placeholder('refreshGeneration')} + 1`,
				expiresAt: rotatedExpiresAt(evaluatedAt),
				graceExpiresAt: sql`${evaluatedAt} + make_interval(secs => ${REFRESH_GRACE_SECONDS}::int)`,
				graceToken: sql`${sql.placeholder('graceToken')}`,
			})
			.where(
				and(
					eq(id, sql.placeholder('id')),
					eq(nonceHash, sql.placeholder('currentNonceHash')),
					eq(refreshGeneration, sql.placeholder('refreshGeneration')),
					isNull(revokedAt),
					sql`${expiresAt} > ${evaluatedAt}`,
					withinAbsoluteLifetimeAt(evaluatedAt),
				),
			)
			.returning({userId, expiresAt, refreshGeneration})
			.prepare(`${labelPrefix}_rotate`)
	},
})

/** Revokes a session family. Clears grace state so no successor secret survives on a dead row */
export const revoke = createPreparedQuery({
	vSchema: V.Select,
	stmtFn: (qx) =>
		qx
			.update(activeTable)
			.set({
				revokedAt: sql`now()`,
				graceExpiresAt: null,
				graceToken: null,
			})
			.where(and(eq(id, sql.placeholder('id')), isNull(revokedAt)))
			.returning({id})
			.prepare(`${labelPrefix}_revoke`),
})
