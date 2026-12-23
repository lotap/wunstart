import {eq, getColumns, sql, type SQL, type SQLWrapper} from 'drizzle-orm'

import {
	createPreparedQuery,
	createQueryFn,
	evaluatedAtParameter,
	evaluatedAtSql,
} from '#/db/helpers/query-fns.ts'
import {ByManyActivityTargets} from '#/db/models/activities---bans/validations.ts'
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

const {id, scope, ipNetwork, failedCredential, userId, anonId, usersArchiveId, anonsArchiveId} =
	getColumns(activeTable)

/**
 * SQL for a ban’s penalty duration in seconds from its total weight, matching
 * `calculatePenaltySeconds`; keep the formula and casts in sync. The caller
 * anchors the interval to the evaluation timestamp supplied by the caller.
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
 * caller supplies one `evaluatedAt` for the whole statement, so the guard and
 * penalty share the same timestamp.
 */
const penaltyExpiresAtSql = (
	expiresAt: SQLWrapper,
	totalWeight: SQLWrapper,
	weightDelta: SQLWrapper,
	evaluatedAt: SQLWrapper,
): SQL<Date> => sql<Date>`CASE
	WHEN ${weightDelta}::bigint > 0 THEN GREATEST(
		${expiresAt},
		${evaluatedAt} + make_interval(secs => ${penaltySecondsSql(sql`${totalWeight} + ${weightDelta}`)})
	)
	ELSE ${expiresAt}
END`

/**
 * Expiry for a ban row merged from two live rows: the later stored expiry or
 * the exponential penalty from their combined weight at `evaluatedAt`,
 * matching `extendMany`. Mirrors calculatePenaltySeconds; keep the formula and
 * casts in sync.
 */
export const mergedBanExpiresAt = ({
	firstExpiresAt,
	secondExpiresAt,
	firstTotalWeight,
	secondTotalWeight,
	evaluatedAt,
}: {
	firstExpiresAt: SQLWrapper
	secondExpiresAt: SQLWrapper
	firstTotalWeight: SQLWrapper
	secondTotalWeight: SQLWrapper
	evaluatedAt: SQLWrapper
}): SQL<Date> => sql<Date>`GREATEST(
	${firstExpiresAt},
	${secondExpiresAt},
	${evaluatedAt} + make_interval(secs => ${penaltySecondsSql(
		sql`${firstTotalWeight} + ${secondTotalWeight}`,
	)})
)`

/// INSERT ///

/**
 * Inserts bans and resolves conflicts for the same scope and target.
 *
 * An active existing row extends by the incoming activity's weight: activity
 * ids and archive ids are sets, total weight adds the incoming activity
 * weight, and expiry uses the shared penalty formula, matching what
 * `extendMany` would do had it seen the row. An expired existing row is
 * reset: the incoming total weight, evidence arrays, and expiry replace the
 * stored ones, so reusing the row never carries a prior window's weight or
 * ids into the new ban. Caller must hold the target claims and supply the
 * captured `evaluatedAt`; every branch compares and writes against it.
 */
export const insertOrMergeMany = createQueryFn({
	vSchema: V.InsertOrMergeMany,
	query: (qx, {bans, activityWeight, evaluatedAt: evaluatedAtValue}) => {
		const {activityIds, activitiesArchiveIds, expiresAt, totalWeight} = getColumns(activeTable)

		const weightDeltaSql = sql`${activityWeight}`

		const evaluatedAt = evaluatedAtSql(evaluatedAtValue)

		return qx
			.insert(activeTable)
			.values(
				bans.map((input) => {
					const {penaltySeconds, ...rest} = input

					return {
						...rest,
						expiresAt: sql`${evaluatedAt} + make_interval(secs => ${penaltySeconds}::double precision)`,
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
						WHEN ${expiresAt} <= ${evaluatedAt} THEN excluded.activity_ids
						ELSE COALESCE((
							SELECT array_agg(DISTINCT x)
							FROM unnest(${activityIds} || excluded.activity_ids) AS x
						), '{}')
					END`,
					activitiesArchiveIds: sql`CASE
						WHEN ${expiresAt} <= ${evaluatedAt} THEN excluded.activities_archive_ids
						ELSE COALESCE((
							SELECT array_agg(DISTINCT x)
							FROM unnest(${activitiesArchiveIds} || excluded.activities_archive_ids) AS x
						), '{}')
					END`,
					expiresAt: sql`CASE
						WHEN ${expiresAt} <= ${evaluatedAt}
							THEN ${evaluatedAt} + make_interval(secs => ${penaltySecondsSql(sql`excluded.total_weight`)})
						ELSE ${penaltyExpiresAtSql(expiresAt, totalWeight, weightDeltaSql, evaluatedAt)}
					END`,
					/** Active rows extend by the incoming activity weight; expired rows reset to the new ban's total. */
					totalWeight: sql`CASE
						WHEN ${expiresAt} <= ${evaluatedAt} THEN excluded.total_weight
						ELSE ${totalWeight} + ${weightDeltaSql}::bigint
					END`,
				},
			})
			.returning({id})
	},
})

/// SELECT ///

/**
 * Locks every existing ban row matching any implicated target, including
 * expired rows, in ascending id order before the caller captures evaluatedAt.
 * Logging calls this after inserting the activity (so its FK parent locks are
 * held first) and before the fresh ban read; retention uses the same id order
 * for its archiving updates.
 */
export const lockByTargetsForUpdate = createPreparedQuery({
	vSchema: ByManyActivityTargets,
	stmtFn: (qx) =>
		qx
			.select({id})
			.from(activeTable)
			.where(
				sql`(
					(${scope} = 'IP_ADDRESS'::ban_scopes AND ${ipNetwork} = ${sql.placeholder('ipNetwork')}::cidr)
					OR (${scope} = 'FAILED_CREDENTIAL'::ban_scopes AND ${failedCredential} = ${sql.placeholder('failedCredential')}::text)
					OR (${scope} = 'ANON'::ban_scopes AND ${anonId} = ${sql.placeholder('anonId')}::uuid)
					OR (${scope} = 'ARCHIVED_ANON'::ban_scopes AND ${anonsArchiveId} = ${sql.placeholder('anonsArchiveId')}::bigint)
					OR (${scope} = 'USER'::ban_scopes AND ${userId} = ${sql.placeholder('userId')}::uuid)
					OR (${scope} = 'ARCHIVED_USER'::ban_scopes AND ${usersArchiveId} = ${sql.placeholder('usersArchiveId')}::bigint)
				)`,
			)
			.orderBy(id)
			.for('update')
			.prepare(`${labelPrefix}_lock_by_targets_for_update`),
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
 * Extends every listed ban in one statement. Caller must first hold the target
 * claims and have locked those rows in the same transaction; this update’s active
 * filter then runs after the lock wait. Each ban's new expiry depends on its
 * current stored total, so SQL calculates it while updating the row. Doing
 * this in TypeScript would require reading the totals first, leaving room for
 * another request to change them before the write. A zero weight records the
 * activity without extending the ban; an update never shortens an existing
 * expiry. Caller must hold the target claims and supply the captured
 * `evaluatedAt` for both the active filter and the new expiry.
 */
export const extendMany = createPreparedQuery({
	vSchema: V.ExtendMany,
	stmtFn: (qx) => {
		const evaluatedAt = evaluatedAtParameter()

		return qx
			.update(activeTable)
			.set({
				activityIds: sql`${activeTable.activityIds} || ${sql.placeholder('activityId')}::uuid`,
				totalWeight: sql`${activeTable.totalWeight} + ${sql.placeholder('weightDelta')}::bigint`,
				expiresAt: penaltyExpiresAtSql(
					activeTable.expiresAt,
					activeTable.totalWeight,
					sql.placeholder('weightDelta'),
					evaluatedAt,
				),
			})
			.where(
				sql`${activeTable.id} = ANY(${sql.placeholder('ids')}::uuid[]) AND ${activeTable.expiresAt} > ${evaluatedAt}`,
			)
			.returning({id})
			.prepare(`${labelPrefix}_extend_many`)
	},
})
