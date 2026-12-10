import {and, desc, eq, getColumns, gte, sql} from 'drizzle-orm'

import {createPreparedQuery, createQueryFn} from '#/db/helpers/query-fns.ts'
import {EXCESSIVE_ACTIVITIES_THRESHOLD} from '#/db/models/activities/consts.ts'

import {
	PENALTY_EXPONENT_GUARD,
	PENALTY_INTERVAL_INITIAL_QTY,
	PENALTY_INTERVAL_MAX_QTY,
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
 * Inserts new bans; if a concurrent transaction already created a ban for the
 * same (scope, target), merges into it instead of failing.
 *
 * Two racing transactions can both observe "no ban for this scope" and
 * both attempt an insert. The `bans_scope_target_unique`
 * constraint arbitrates the race at the row level with no locks
 * on the happy path, and this DO UPDATE folds the loser's data into
 * the winner's row so it commits either way:
 *
 * - activity id arrays are unioned as sets: duplicates dropped, order not
 *   meaningful (consumers match via ANY()/@>, never by position)
 * - expiry keeps the larger penalty via GREATEST, convergent under concurrency
 *   exactly like {@link extendMany}
 * - total_weight accumulates additively; see the note at the set below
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
					/**
					 * Merged as sets: unnest + DISTINCT drops any id the winner's row
					 * already carries (the arrays are consumed as unordered sets via
					 * ANY()/@> joins). COALESCE guards the empty-input case, where
					 * array_agg over zero rows would return NULL against a NOT NULL
					 * column
					 */
					activityIds: sql`COALESCE((
							SELECT array_agg(DISTINCT x)
							FROM unnest(${activeTable.activityIds} || excluded.activity_ids) AS x
						), '{}')`,
					activitiesArchiveIds: sql`COALESCE((
							SELECT array_agg(DISTINCT x)
							FROM unnest(${activeTable.activitiesArchiveIds} || excluded.activities_archive_ids) AS x
						), '{}')`,
					expiresAt: sql`GREATEST(${activeTable.expiresAt}, excluded.expires_at)`,
					/**
					 * Additive merge. Both racers computed their totals from overlapping
					 * windows, so the sum can double-count shared rows post-race. That
					 * only ever over-states weight, the safe direction for a security
					 * control.
					 */
					totalWeight: sql`${activeTable.totalWeight} + excluded.total_weight`,
				},
			})
			.returning({id})
	},
})

/// SELECT ///

/**
 * The latest live ban targeting a User. A restore re-points archived bans back
 * to `userId`; this is the post-restore check that withholds a session while
 * the ban still runs. The projection types `expiresAt` non-null because the
 * predicate excludes a null expiry.
 */
export const selectActiveByUser = createPreparedQuery({
	vSchema: V.ByUser,
	stmtFn: (qx) =>
		qx
			.select({expiresAt: sql<Date>`${activeTable.expiresAt}`})
			.from(activeTable)
			.where(
				and(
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
 * Touches every listed ban in ONE statement: appends the new activity's id, adds
 * its weight to the ban's total_weight accumulator, and pushes the expiry out by
 * a penalty derived from the ban's post-incoming total when that weight is
 * positive.
 *
 * A zero delta records the activity and leaves the expiry alone. Weight-0 rows
 * reach here too — allowance-exhausted denials, dead sessions, defects — and
 * `GREATEST(expires_at, now() + penalty)` would re-anchor the ban to a fresh
 * penalty on every one of them, so an unweighted request could keep a ban alive
 * indefinitely. Only weighted activity moves the expiry.
 *
 * The per-ban interval is computed inside SQL from the post-incoming total:
 * the SET clause reads pre-update values, so the incoming weight is added
 * explicitly. That matches the seeded total at creation and lets a
 * full-threshold refusal double the active ban. The guard inside `power` keeps
 * the exponent bounded so `power(2, huge)` cannot error before the duration
 * cap binds; the duration cap then compares doubles, and one `::int` after
 * `LEAST` feeds `make_interval`. This is a deliberate SQL port of
 * calculatePenaltyTime; change them together. GREATEST keeps extensions
 * convergent under concurrency: racing transactions can never shorten a ban,
 * the larger penalty wins regardless of commit order.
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
						now() + make_interval(mins => LEAST(
							ceil(${PENALTY_INTERVAL_INITIAL_QTY}::double precision * power(
								2::double precision,
								LEAST(
									(${activeTable.totalWeight} + ${sql.placeholder('weightDelta')})::double precision / ${EXCESSIVE_ACTIVITIES_THRESHOLD}::double precision - 1,
									${PENALTY_EXPONENT_GUARD}::double precision
								)
							)),
							${PENALTY_INTERVAL_MAX_QTY}::double precision
						)::int)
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
