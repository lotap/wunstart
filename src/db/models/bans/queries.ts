import {and, desc, eq, getColumns, gte, sql} from 'drizzle-orm'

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

/// INSERT ///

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
				expiresAt: sql`now() + ${sql.placeholder('penaltyInterval')}::interval`,
			})
			.returning({id})
			.prepare(`${labelPrefix}_insert`),
})

/**
 * Inserts bans and merges a concurrent insert for the same scope and target.
 * Activity ids are sets, the later expiry wins, and total weight is additive.
 */
export const insertOrMergeMany = createQueryFn({
	vSchema: V.InsertMany,
	query: (qx, inputs) => {
		const {scope, ipNetwork, failedCredential, userId, anonId, usersArchiveId, anonsArchiveId} =
			getColumns(activeTable)

		return qx
			.insert(activeTable)
			.values(
				inputs.map((input) => {
					const {penaltyInterval, ...rest} = input

					return {
						...rest,
						expiresAt: sql`now() + ${penaltyInterval}::interval`,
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
					/** Arrays are unordered sets; COALESCE keeps an empty union non-null. */
					activityIds: sql`COALESCE((
							SELECT array_agg(DISTINCT x)
							FROM unnest(${activeTable.activityIds} || excluded.activity_ids) AS x
						), '{}')`,
					activitiesArchiveIds: sql`COALESCE((
							SELECT array_agg(DISTINCT x)
							FROM unnest(${activeTable.activitiesArchiveIds} || excluded.activities_archive_ids) AS x
						), '{}')`,
					expiresAt: sql`GREATEST(${activeTable.expiresAt}, excluded.expires_at)`,
					/** Over-counting overlapping windows is safe; under-counting is not. */
					totalWeight: sql`${activeTable.totalWeight} + excluded.total_weight`,
				},
			})
			.returning({id})
	},
})

/// SELECT ///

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

/** Latest live USER-scope ban; a restore withholds the session while it runs. */
export const selectActiveByUser = createPreparedQuery({
	vSchema: V.ByUser,
	stmtFn: (qx) =>
		qx
			.select({expiresAt: sql<Date>`${activeTable.expiresAt}`})
			.from(activeTable)
			.where(
				and(
					eq(activeTable.scope, 'USER'),
					eq(activeTable.userId, sql.placeholder('userId')),
					gte(activeTable.expiresAt, sql`now()`),
				),
			)
			.orderBy(desc(activeTable.expiresAt))
			.limit(1)
			.prepare(`${labelPrefix}_select_active_by_user`),
})

/// UPDATE ///

/**
 * Extends every listed ban in one statement. Each ban's new expiry depends on
 * its current stored total, so SQL calculates it while updating the row. Doing
 * this in TypeScript would require reading the totals first, leaving room for
 * another request to change them before the write. Keep this formula in sync
 * with calculatePenaltyTime. A zero weight records the activity without
 * extending the ban; an update never shortens an existing expiry.
 */
export const extendMany = createPreparedQuery({
	vSchema: V.ExtendMany,
	stmtFn: (qx) =>
		qx
			.update(activeTable)
			.set({
				activityIds: sql`${activeTable.activityIds} || ${sql.placeholder('activityId')}::uuid`,
				totalWeight: sql`${activeTable.totalWeight} + ${sql.placeholder('weightDelta')}::bigint`,
				expiresAt: sql`CASE
					WHEN ${sql.placeholder('weightDelta')}::bigint > 0 THEN GREATEST(
						${activeTable.expiresAt},
						now() + make_interval(secs => LEAST(
							ceil(power(
								2::double precision,
								LEAST(
									(${activeTable.totalWeight} + ${sql.placeholder('weightDelta')})::double precision / ${EXCESSIVE_ACTIVITIES_THRESHOLD}::double precision - 1,
									${PENALTY_EXPONENT_GUARD}::double precision
								)
							)) * ${PENALTY_INTERVAL_INITIAL_SECONDS}::double precision,
							${PENALTY_INTERVAL_MAX_SECONDS}::double precision
						)::double precision)
					)
					ELSE ${activeTable.expiresAt}
				END`,
			})
			.where(
				sql`${activeTable.id} = ANY(${sql.placeholder('ids')}::uuid[]) AND ${activeTable.expiresAt} >= now()`,
			)
			.returning({id})
			.prepare(`${labelPrefix}_extend_many`),
})
