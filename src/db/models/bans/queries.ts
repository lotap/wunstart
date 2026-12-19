import {eq, getColumns, sql} from 'drizzle-orm'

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
				expiresAt: sql`now() + make_interval(secs => ${sql.placeholder('penaltySeconds')}::double precision)`,
			})
			.returning({id})
			.prepare(`${labelPrefix}_insert`),
})

/**
 * Inserts bans and resolves conflicts for the same scope and target.
 *
 * An active existing row merges: activity ids and archive ids are sets, the
 * later expiry wins, and total weight is additive. An expired existing row is
 * reset: the incoming total weight and evidence arrays replace the stored
 * ones, so reusing the row never carries a prior window's weight or ids into
 * the new ban. The later expiry wins either way.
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
					const {penaltySeconds, ...rest} = input

					return {
						...rest,
						expiresAt: sql`now() + make_interval(secs => ${penaltySeconds}::double precision)`,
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
						WHEN ${activeTable.expiresAt} < now() THEN excluded.activity_ids
						ELSE COALESCE((
							SELECT array_agg(DISTINCT x)
							FROM unnest(${activeTable.activityIds} || excluded.activity_ids) AS x
						), '{}')
					END`,
					activitiesArchiveIds: sql`CASE
						WHEN ${activeTable.expiresAt} < now() THEN excluded.activities_archive_ids
						ELSE COALESCE((
							SELECT array_agg(DISTINCT x)
							FROM unnest(${activeTable.activitiesArchiveIds} || excluded.activities_archive_ids) AS x
						), '{}')
					END`,
					expiresAt: sql`GREATEST(${activeTable.expiresAt}, excluded.expires_at)`,
					/** Active-row merge: over-counting overlapping windows is safe; under-counting is not. */
					totalWeight: sql`CASE
						WHEN ${activeTable.expiresAt} < now() THEN excluded.total_weight
						ELSE ${activeTable.totalWeight} + excluded.total_weight
					END`,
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

/// UPDATE ///

/**
 * Extends every listed ban in one statement. Each ban's new expiry depends on
 * its current stored total, so SQL calculates it while updating the row. Doing
 * this in TypeScript would require reading the totals first, leaving room for
 * another request to change them before the write. Keep this formula in sync
 * with calculatePenaltySeconds. A zero weight records the activity without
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
