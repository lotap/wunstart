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
 * anchors the interval to `clock_timestamp()` (execution time).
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
 * penalty starts from `clock_timestamp()` (execution time), so a lock wait
 * before the write does not shorten the extension.
 */
const penaltyExpiresAtSql = (
	expiresAt: SQLWrapper,
	totalWeight: SQLWrapper,
	weightDelta: SQLWrapper,
): SQL<Date> => sql<Date>`CASE
	WHEN ${weightDelta}::bigint > 0 THEN GREATEST(
		${expiresAt},
		clock_timestamp() + make_interval(secs => ${penaltySecondsSql(sql`${totalWeight} + ${weightDelta}`)})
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
 * ids into the new ban. Active/expired checks and new expiries use
 * `clock_timestamp()` (execution time): the expired branch recomputes its
 * penalty at update time rather than copying the `excluded` row's expiry,
 * which VALUES may have evaluated before the conflict lock wait.
 */
export const insertOrMergeMany = createQueryFn({
	vSchema: V.InsertOrMergeMany,
	query: (qx, {bans, activityWeight}) => {
		const {scope, ipNetwork, failedCredential, userId, anonId, usersArchiveId, anonsArchiveId} =
			getColumns(activeTable)

		const weightDeltaSql = sql`${activityWeight}`

		return qx
			.insert(activeTable)
			.values(
				bans.map((input) => {
					const {penaltySeconds, ...rest} = input

					return {
						...rest,
						expiresAt: sql`clock_timestamp() + make_interval(secs => ${penaltySeconds}::double precision)`,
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
						WHEN ${activeTable.expiresAt} < clock_timestamp() THEN excluded.activity_ids
						ELSE COALESCE((
							SELECT array_agg(DISTINCT x)
							FROM unnest(${activeTable.activityIds} || excluded.activity_ids) AS x
						), '{}')
					END`,
					activitiesArchiveIds: sql`CASE
						WHEN ${activeTable.expiresAt} < clock_timestamp() THEN excluded.activities_archive_ids
						ELSE COALESCE((
							SELECT array_agg(DISTINCT x)
							FROM unnest(${activeTable.activitiesArchiveIds} || excluded.activities_archive_ids) AS x
						), '{}')
					END`,
					expiresAt: sql`CASE
						WHEN ${activeTable.expiresAt} < clock_timestamp()
							THEN clock_timestamp() + make_interval(secs => ${penaltySecondsSql(sql`excluded.total_weight`)})
						ELSE ${penaltyExpiresAtSql(activeTable.expiresAt, activeTable.totalWeight, weightDeltaSql)}
					END`,
					/** Active rows extend by the incoming activity weight; expired rows reset to the new ban's total. */
					totalWeight: sql`CASE
						WHEN ${activeTable.expiresAt} < clock_timestamp() THEN excluded.total_weight
						ELSE ${activeTable.totalWeight} + ${weightDeltaSql}::bigint
					END`,
				},
			})
			.returning({id})
	},
})

/// SELECT ///

/**
 * Locks the listed bans for update before their guarded extension. This lock
 * read has no execution-clock predicate; the subsequent update then evaluates
 * its active filter after any wait this lock incurred.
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
 * expiry. The active filter and penalty use `clock_timestamp()` (execution
 * time), so a lock wait cannot extend or skip a ban against a stale
 * transaction clock.
 */
export const extendMany = createPreparedQuery({
	vSchema: V.ExtendMany,
	stmtFn: (qx) =>
		qx
			.update(activeTable)
			.set({
				activityIds: sql`${activeTable.activityIds} || ${sql.placeholder('activityId')}::uuid`,
				totalWeight: sql`${activeTable.totalWeight} + ${sql.placeholder('weightDelta')}::bigint`,
				expiresAt: penaltyExpiresAtSql(
					activeTable.expiresAt,
					activeTable.totalWeight,
					sql.placeholder('weightDelta'),
				),
			})
			.where(
				sql`${activeTable.id} = ANY(${sql.placeholder('ids')}::uuid[]) AND ${activeTable.expiresAt} >= clock_timestamp()`,
			)
			.returning({id})
			.prepare(`${labelPrefix}_extend_many`),
})
