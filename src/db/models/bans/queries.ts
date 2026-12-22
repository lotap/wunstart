import {eq, getColumns, sql, type SQL, type SQLWrapper} from 'drizzle-orm'

import {createPreparedQuery, createQueryFn} from '#/db/helpers/query-fns.ts'
import {EXCESSIVE_ACTIVITIES_THRESHOLD} from '#/db/models/activities/consts.ts'

import {
	PENALTY_EXPONENT_GUARD,
	PENALTY_INTERVAL_INITIAL_SECONDS,
	PENALTY_INTERVAL_MAX_SECONDS,
} from './consts.ts'
import {activeTable, tableName} from './schemas.ts'
import * as V from './validations.ts'

/// PRIMITIVES ///

const labelPrefix = tableName

const {id} = getColumns(activeTable)

/**
 * SQL for a ban’s penalty duration in seconds from its total weight, matching
 * `calculatePenaltySeconds`; keep the formula and casts in sync. The caller
 * anchors the interval to its execution-time timestamp snapshot.
 */
const penaltySecondsSql = (totalWeight: SQLWrapper): SQL<number> => sql<number>`LEAST(
	ceil(power(
		2::double precision,
		LEAST(
			(${totalWeight})::double precision / ${EXCESSIVE_ACTIVITIES_THRESHOLD}::double precision - 1,
			${PENALTY_EXPONENT_GUARD}::double precision
		)
	)) * ${PENALTY_INTERVAL_INITIAL_SECONDS}::double precision,
	${PENALTY_INTERVAL_MAX_SECONDS}::double precision
)::double precision`

/**
 * SQL for a ban row's expiry after adding an incoming activity's weight: zero
 * weight keeps the current expiry; positive weight takes the later of the
 * current expiry and the exponential penalty from the post-delta total.
 * Mirrors calculatePenaltySeconds; keep the formula and casts in sync. The
 * caller supplies one execution-time timestamp snapshot for the whole
 * statement, so the guard and penalty cannot split across volatile clock reads.
 */
const penaltyExpiresAtSql = (
	expiresAt: SQLWrapper,
	totalWeight: SQLWrapper,
	weightDelta: SQLWrapper,
	at: SQLWrapper,
): SQL<Date> => sql<Date>`CASE
	WHEN ${weightDelta}::bigint > 0 THEN GREATEST(
		${expiresAt},
		${at} + make_interval(secs => ${penaltySecondsSql(sql`${totalWeight} + ${weightDelta}`)})
	)
	ELSE ${expiresAt}
END`

/// INSERT ///

/** Inserts a ban whose penalty starts from execution time, not transaction start. */
export const insert = createPreparedQuery({
	vSchema: V.Insert,
	stmtFn: (qx) =>
		qx
			.insert(activeTable)
			.values({
				scope: sql.placeholder('scope'),
				ipNetwork: sql.placeholder('ipNetwork'),
				userId: sql.placeholder('userId'),
				anonId: sql.placeholder('anonId'),
				failedCredential: sql.placeholder('failedCredential'),
				usersArchiveId: sql.placeholder('usersArchiveId'),
				anonsArchiveId: sql.placeholder('anonsArchiveId'),
				activityIds: sql.placeholder('activityIds'),
				activitiesArchiveIds: sql.placeholder('activitiesArchiveIds'),
				expiresAt: sql`clock_timestamp() + make_interval(secs => ${sql.placeholder('penaltySeconds')}::double precision)`,
			})
			.returning({id})
			.prepare(`${labelPrefix}_insert`),
})

/**
 * Inserts bans and resolves conflicts for the same scope and target.
 *
 * An active existing row extends by the incoming activity's weight: activity
 * ids and archive ids are sets, total weight adds the incoming activity
 * weight, and expiry uses the shared penalty formula, matching what
 * `extendMany` would do had it seen the row. An expired existing row is
 * reset: the incoming total weight, evidence arrays, and expiry replace the
 * stored ones, so reusing the row never carries a prior window's weight or
 * ids into the new ban. The conflict branches share a `clock` CTE referenced
 * across multiple expressions (materialized once by PostgreSQL) and only by
 * the conflict branches, so its single `clock_timestamp()` is evaluated after
 * any conflict lock wait and every CASE and expiry expression uses one
 * snapshot; the inserted-row expiry is only a statement-time value for a fresh
 * row that does not conflict.
 */
export const insertOrMergeMany = createQueryFn({
	vSchema: V.InsertOrMergeMany,
	query: (qx, {bans, activityWeight}) => {
		const {
			scope,
			ipNetwork,
			failedCredential,
			userId,
			anonId,
			usersArchiveId,
			anonsArchiveId,
			activityIds,
			activitiesArchiveIds,
			expiresAt,
			totalWeight,
		} = getColumns(activeTable)

		const weightDeltaSql = sql`${activityWeight}`

		const clock = qx
			.$with('clock')
			.as(qx.select({at: sql<Date>`clock_timestamp()`.as('at')}).from(sql`(SELECT 1) AS one`))

		const at = sql`(SELECT at FROM clock)`

		return qx
			.with(clock)
			.insert(activeTable)
			.values(
				bans.map((input) => {
					const {penaltySeconds, ...rest} = input

					return {
						...rest,
						expiresAt: sql`statement_timestamp() + make_interval(secs => ${penaltySeconds}::double precision)`,
					}
				}),
			)
			.onConflictDoUpdate({
				target: [
					scope,
					ipNetwork,
					failedCredential,
					userId,
					anonId,
					usersArchiveId,
					anonsArchiveId,
				],
				set: {
					/** Active rows merge; arrays are unordered sets with the empty union coalesced. */
					activityIds: sql`CASE
						WHEN ${expiresAt} < ${at} THEN excluded.activity_ids
						ELSE COALESCE((
							SELECT array_agg(DISTINCT x)
							FROM unnest(${activityIds} || excluded.activity_ids) AS x
						), '{}')
					END`,
					activitiesArchiveIds: sql`CASE
						WHEN ${expiresAt} < ${at} THEN excluded.activities_archive_ids
						ELSE COALESCE((
							SELECT array_agg(DISTINCT x)
							FROM unnest(${activitiesArchiveIds} || excluded.activities_archive_ids) AS x
						), '{}')
					END`,
					expiresAt: sql`CASE
						WHEN ${expiresAt} < ${at}
							THEN ${at} + make_interval(secs => ${penaltySecondsSql(sql`excluded.total_weight`)})
						ELSE ${penaltyExpiresAtSql(expiresAt, totalWeight, weightDeltaSql, at)}
					END`,
					/** Active rows extend by the incoming activity weight; expired rows reset to the new ban's total. */
					totalWeight: sql`CASE
						WHEN ${expiresAt} < ${at} THEN excluded.total_weight
						ELSE ${totalWeight} + ${weightDeltaSql}::bigint
					END`,
				},
			})
			.returning({id})
	},
})

/// SELECT ///

/**
 * Locks the listed bans for update before their guarded extension. This lock
 * read has no clock predicate; the subsequent update then evaluates its active
 * filter after any wait this lock incurred.
 */
export const lockManyForUpdate = createPreparedQuery({
	vSchema: V.LockMany,
	stmtFn: (qx) =>
		qx
			.select({id})
			.from(activeTable)
			.where(sql`${activeTable.id} = ANY(${sql.placeholder('ids')}::uuid[])`)
			.for('update')
			.prepare(`${labelPrefix}_lock_many_for_update`),
})

/**
 * Serializes activity logging for one ban target. Logging takes these
 * transaction-scoped advisory locks for every scope its activity implicates,
 * in deterministic key order, before inserting the activity or reading the
 * fresh threshold. Concurrent activities for the same target therefore run
 * one after another, so the later transaction sees the earlier transaction’s
 * committed activity and ban instead of both missing the other’s weight.
 */
export const lockTarget = createPreparedQuery({
	vSchema: V.LockTarget,
	stmtFn: (qx) =>
		qx
			.select({
				locked: sql`pg_advisory_xact_lock(hashtextextended(${sql.placeholder('key')}::text, 0))`,
			})
			.from(sql`(SELECT 1) AS lock_target`)
			.prepare(`${labelPrefix}_lock_target`),
})

/** Selects one active ban by id for the archive cascade. */
export const select = createPreparedQuery({
	vSchema: V.Select,
	stmtFn: (qx) =>
		qx
			.select()
			.from(activeTable)
			.where(eq(id, sql.placeholder('id')))
			.limit(1)
			.prepare(`${labelPrefix}_select`),
})

/// UPDATE ///

/**
 * Extends every listed ban in one statement. Caller must first lock those ids
 * with {@link lockManyForUpdate} in the same transaction; this update’s active
 * filter then runs after the lock wait. Each ban's new expiry depends on its
 * current stored total, so SQL calculates it while updating the row. Doing
 * this in TypeScript would require reading the totals first, leaving room for
 * another request to change them before the write. A zero weight records the
 * activity without extending the ban; an update never shortens an existing
 * expiry. The active filter and penalty share `statement_timestamp()`, fixed
 * for the statement after the caller’s lock wait, so the guard and the new
 * expiry cannot read different times.
 */
export const extendMany = createPreparedQuery({
	vSchema: V.ExtendMany,
	stmtFn: (qx) => {
		const at = sql`statement_timestamp()`

		return qx
			.update(activeTable)
			.set({
				activityIds: sql`${activeTable.activityIds} || ${sql.placeholder('activityId')}::uuid`,
				totalWeight: sql`${activeTable.totalWeight} + ${sql.placeholder('weightDelta')}::bigint`,
				expiresAt: penaltyExpiresAtSql(
					activeTable.expiresAt,
					activeTable.totalWeight,
					sql.placeholder('weightDelta'),
					at,
				),
			})
			.where(
				sql`${activeTable.id} = ANY(${sql.placeholder('ids')}::uuid[]) AND ${activeTable.expiresAt} >= ${at}`,
			)
			.returning({id})
			.prepare(`${labelPrefix}_extend_many`)
	},
})
