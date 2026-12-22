import {and, eq, getColumns, gt, gte, isNotNull, sql} from 'drizzle-orm'
import type {PgColumn} from 'drizzle-orm/pg-core'

import {createQueryFn, createPreparedQuery} from '#/db/helpers/query-fns.ts'
import type {QueryExecutor} from '#/db/helpers/types.ts'
import {
	EXCESSIVE_ACTIVITIES_THRESHOLD,
	EXCESSIVE_ACTIVITIES_WINDOW_INTERVAL,
} from '#/db/models/activities/consts.ts'
import {activeTable as activities} from '#/db/models/activities/schemas.ts'
import {activeTable as bans, archiveTable as bansArchive} from '#/db/models/bans/schemas.ts'

import {activeTable as activityScopes} from './schemas.ts'
import * as V from './validations.ts'

type Source = 'active_bans' | 'excessive_activities'

const {
	failedCredential: activityFailedCredential,
	anonId: activityAnonId,
	anonsArchiveId: activityAnonsArchiveId,
	id: activityId,
	ipNetwork: activityIpNetwork,
	timestamp: activityTimestamp,
	userId: activityUserId,
	usersArchiveId: activityUsersArchiveId,
	weight: activityWeight,
} = getColumns(activities)

/** Canonical subject scope for each ban scope; archived twins share the active subject scope. */
const attributedScopeForBanScope: Record<V.BanScope, V.AttributedBanScope> = {
	IP_ADDRESS: 'IP_ADDRESS',
	FAILED_CREDENTIAL: 'FAILED_CREDENTIAL',
	ANON: 'ANON',
	ARCHIVED_ANON: 'ANON',
	USER: 'USER',
	ARCHIVED_USER: 'USER',
}

/** True when the activity has an attribution row for the canonical scope. */
const attributedTo = (scope: V.AttributedBanScope) =>
	sql<boolean>`exists (select 1 from ${activityScopes} where ${activityScopes.activityId} = ${activities.id} and ${activityScopes.scope} = ${scope}::attributed_ban_scopes)`

/// INSERT ///

/** Records which canonical scopes an activity's weight counts toward. */
export const insertActivityBanScopes = createQueryFn({
	vSchema: V.InsertManyActivityBanScopes,
	query: (qx, rows) => qx.insert(activityScopes).values(rows.map((row) => ({...row}))),
})

const {
	id: banId,
	ipNetwork: banIpNetwork,
	failedCredential: banFailedCredential,
	userId: banUserId,
	anonId: banAnonId,
	usersArchiveId: banUsersArchiveId,
	anonsArchiveId: banAnonsArchiveId,
	scope: banScope,
	expiresAt: banExpiresAt,
	totalWeight: banTotalWeight,
} = getColumns(bans)

/**
 * The sliding window every excessive-activity arm aggregates over. Stays on
 * transaction-start `now()` to match activity insertion timestamps and keep
 * the timestamp index bounds stable, unlike {@link bansArm}'s evaluation-time
 * expiry check.
 */
const withinWindow = gte(
	activityTimestamp,
	sql`now() - ${EXCESSIVE_ACTIVITIES_WINDOW_INTERVAL}::interval`,
)

/**
 * One excessive-activity arm: aggregates only rows carrying this specific
 * target within the sliding window. Filter-first is what keeps the ban check
 * O(subject's rows) instead of O(global window). The per-target indexes on
 * activities are what make each arm cheap
 *
 * Non-key target columns are NULL literals: they are not in GROUP BY, and the
 * scope alone tells consumers which column carries the subject.
 */
const excessiveArm = (
	qx: QueryExecutor,
	scope: V.BanScope,
	targetColumn: PgColumn,
	placeholderName: string,
	keySelection: {
		ipNetwork?: ReturnType<typeof sql<string | null>>
		failedCredential?: ReturnType<typeof sql<string | null>>
		userId?: ReturnType<typeof sql<string | null>>
		anonId?: ReturnType<typeof sql<string | null>>
		usersArchiveId?: ReturnType<typeof sql<bigint | null>>
		anonsArchiveId?: ReturnType<typeof sql<bigint | null>>
	},
) =>
	qx
		.select({
			id: sql<string | null>`null`.as('id'),
			ipNetwork: (keySelection.ipNetwork ?? sql<string | null>`null`).as('ip_network'),
			failedCredential: (keySelection.failedCredential ?? sql<string | null>`null`).as(
				'failed_credential',
			),
			userId: (keySelection.userId ?? sql<string | null>`null`).as('user_id'),
			anonId: (keySelection.anonId ?? sql<string | null>`null`).as('anon_id'),
			usersArchiveId: (keySelection.usersArchiveId ?? sql<bigint | null>`null`).as(
				'users_archive_id',
			),
			anonsArchiveId: (keySelection.anonsArchiveId ?? sql<bigint | null>`null`).as(
				'anons_archive_id',
			),
			scope: sql<V.BanScope>`${scope}::ban_scopes`.as('scope'),
			totalWeight: sql<bigint>`sum(${activityWeight})`.as('total_weight'),
			expiresAt: sql<Date | null>`null`.as('expires_at'),
			source: sql<Source>`'excessive_activities'`.as('source'),
		})
		.from(activities)
		.where(
			and(
				withinWindow,
				isNotNull(targetColumn),
				eq(targetColumn, sql.placeholder(placeholderName)),
				attributedTo(attributedScopeForBanScope[scope]),
			),
		)
		.groupBy(targetColumn)
		.having(
			// drizzle mis-generates SQL when the threshold is bound as a real BigInt, so interpolate the number directly
			sql`sum(${activityWeight}) >= ${EXCESSIVE_ACTIVITIES_THRESHOLD}`,
		)

/**
 * One active-ban arm: reads this target's unexpired ban row directly. Mirrors
 * the excessive arms so each scope is a single-index-shaped lookup, with no OR
 * across the target columns and no view handoff
 */
const bansArm = (qx: QueryExecutor, targetColumn: PgColumn, placeholderName: string) =>
	qx
		.select({
			id: sql<string | null>`${banId}`.as('id'),
			/** `text`, not `host`: the mask is part of the key and must survive */
			ipNetwork: sql<string | null>`${banIpNetwork}::text`.as('ip_network'),
			failedCredential: sql<string | null>`${banFailedCredential}`.as('failed_credential'),
			userId: sql<string | null>`${banUserId}`.as('user_id'),
			anonId: sql<string | null>`${banAnonId}`.as('anon_id'),
			usersArchiveId: sql<bigint | null>`${banUsersArchiveId}`.as('users_archive_id'),
			anonsArchiveId: sql<bigint | null>`${banAnonsArchiveId}`.as('anons_archive_id'),
			scope: sql<V.BanScope>`${banScope}`.as('scope'),
			totalWeight: sql<bigint>`${banTotalWeight}`.as('total_weight'),
			expiresAt: sql<Date | null>`${banExpiresAt}`.as('expires_at'),
			source: sql<Source>`'active_bans'`.as('source'),
		})
		.from(bans)
		.where(
			and(
				/** Read-only pre-check: one statement snapshot; mutations use captured evaluation time. */
				gt(banExpiresAt, sql`statement_timestamp()`),
				isNotNull(targetColumn),
				eq(targetColumn, sql.placeholder(placeholderName)),
			),
		)

/**
 * One active-activity arm for a caller-supplied lookback. It aggregates the
 * subject's own attributed weight over that span without applying a threshold
 * or the ban window; the caller owns both choices. Uses transaction-start
 * `now()` like {@link withinWindow} to match activity insertion timestamps.
 */
const activityWeightLookbackArm = (
	qx: QueryExecutor,
	scope: V.BanScope,
	targetColumn: PgColumn,
	placeholderName: string,
) =>
	qx
		.select({
			scope: sql<V.BanScope>`${scope}::ban_scopes`.as('scope'),
			totalWeight: sql<bigint>`sum(${activityWeight})`.as('total_weight'),
		})
		.from(activities)
		.where(
			and(
				gte(
					activityTimestamp,
					sql`now() - (${sql.placeholder('lookbackMs')}::double precision * interval '1 millisecond')`,
				),
				isNotNull(targetColumn),
				eq(targetColumn, sql.placeholder(placeholderName)),
				attributedTo(attributedScopeForBanScope[scope]),
			),
		)
		.groupBy(targetColumn)

/**
 * Returns attributed activity weight in the active `activities` table over a
 * caller-supplied lookback from the database clock, independently per subject.
 * Archived activities are intentionally excluded: archives are inactive data,
 * not a reputation store. No threshold or fixed window is applied here.
 */
export const selectActivityWeightsByTargetsForLookback = createPreparedQuery({
	vSchema: V.ByManyActivityTargetsLookback,
	stmtFn: (qx) =>
		activityWeightLookbackArm(qx, 'IP_ADDRESS', activityIpNetwork, 'ipNetwork')
			.unionAll(activityWeightLookbackArm(qx, 'USER', activityUserId, 'userId'))
			.unionAll(activityWeightLookbackArm(qx, 'ANON', activityAnonId, 'anonId'))
			.unionAll(
				activityWeightLookbackArm(
					qx,
					'FAILED_CREDENTIAL',
					activityFailedCredential,
					'failedCredential',
				),
			)
			.unionAll(
				activityWeightLookbackArm(qx, 'ARCHIVED_USER', activityUsersArchiveId, 'usersArchiveId'),
			)
			.unionAll(
				activityWeightLookbackArm(qx, 'ARCHIVED_ANON', activityAnonsArchiveId, 'anonsArchiveId'),
			)
			.prepare('activity_weights_by_targets_for_lookback_select'),
})

/**
 * The ban pre-check behind every logged activity and credential sign-in flow:
 * returns the subject's current bans and any scope whose windowed activity
 * weight has crossed the threshold.
 *
 * One UNION arm per (source, scope). Never an OR across targets and never a
 * whole-window aggregate; the arm helpers below own the per-arm shape.
 *
 * Output shape is stable across sources:
 * `{source, scope, targets..., totalWeight}`; activity id arrays are NOT
 * returned. Nobody consumes them here, and new bans fetch their ids via
 * {@link selectActivityIdsByTarget} on the rare threshold-crossing path.
 */
export const selectCurrentBansAndExcessiveActivitiesByTargets = createPreparedQuery({
	vSchema: V.ByManyActivityTargets,
	stmtFn: (qx) =>
		bansArm(qx, banIpNetwork, 'ipNetwork')
			.unionAll(bansArm(qx, banUserId, 'userId'))
			.unionAll(bansArm(qx, banAnonId, 'anonId'))
			.unionAll(bansArm(qx, banFailedCredential, 'failedCredential'))
			.unionAll(bansArm(qx, banUsersArchiveId, 'usersArchiveId'))
			.unionAll(bansArm(qx, banAnonsArchiveId, 'anonsArchiveId'))
			.unionAll(
				excessiveArm(qx, 'IP_ADDRESS', activityIpNetwork, 'ipNetwork', {
					ipNetwork: sql<string | null>`${activityIpNetwork}::text`,
				}),
			)
			.unionAll(
				excessiveArm(qx, 'USER', activityUserId, 'userId', {
					userId: sql<string | null>`${activityUserId}`,
				}),
			)
			.unionAll(
				excessiveArm(qx, 'ANON', activityAnonId, 'anonId', {
					anonId: sql<string | null>`${activityAnonId}`,
				}),
			)
			.unionAll(
				excessiveArm(qx, 'FAILED_CREDENTIAL', activityFailedCredential, 'failedCredential', {
					failedCredential: sql<string | null>`${activityFailedCredential}`,
				}),
			)
			.unionAll(
				excessiveArm(qx, 'ARCHIVED_USER', activityUsersArchiveId, 'usersArchiveId', {
					usersArchiveId: sql<bigint | null>`${activityUsersArchiveId}`,
				}),
			)
			.unionAll(
				excessiveArm(qx, 'ARCHIVED_ANON', activityAnonsArchiveId, 'anonsArchiveId', {
					anonsArchiveId: sql<bigint | null>`${activityAnonsArchiveId}`,
				}),
			)
			.prepare('current_bans_and_excessive_activities_select_by_target'),
})

/**
 * Fetches one subject's activity ids within the sliding window. Only used when
 * creating a new ban (rare): the ids become the ban row's audit references.
 *
 * Built dynamically instead of prepared: the caller has already narrowed to a
 * single scope ({@link V.BySingleActivityTarget} enforces exactly one non-null target),
 * so the WHERE carries only that one condition, with no multi-way OR and no
 * unused placeholders. Non-prepared is fine for a rare-path query
 */
export const selectActivityIdsByTarget = createQueryFn({
	vSchema: V.BySingleActivityTarget,
	query: (qx, targets) => {
		const targetColumns = {
			ipNetwork: activityIpNetwork,
			failedCredential: activityFailedCredential,
			userId: activityUserId,
			anonId: activityAnonId,
			usersArchiveId: activityUsersArchiveId,
			anonsArchiveId: activityAnonsArchiveId,
		} satisfies Record<string, PgColumn>

		const targetScopes = {
			ipNetwork: 'IP_ADDRESS',
			failedCredential: 'FAILED_CREDENTIAL',
			userId: 'USER',
			anonId: 'ANON',
			usersArchiveId: 'ARCHIVED_USER',
			anonsArchiveId: 'ARCHIVED_ANON',
		} satisfies Record<keyof typeof targetColumns, V.BanScope>

		/**
		 * Runtime null check (not a type-level one): callers pass nulls for every
		 * non-chosen scope regardless of what the decoded types claim
		 */
		const conditions = Object.entries(targets)
			.filter((entry): entry is [keyof typeof targetColumns, string | bigint] => entry[1] != null)
			.flatMap(([name, value]) => {
				const column = targetColumns[name]
				const scope = targetScopes[name]

				return [
					and(
						isNotNull(column),
						eq(column, value),
						attributedTo(attributedScopeForBanScope[scope]),
					),
				]
			})

		return qx
			.select({
				activityIds: sql<string[]>`coalesce(array_agg(${activityId}), '{}')`.as('activity_ids'),
			})
			.from(activities)
			.where(and(withinWindow, ...conditions))
	},
})

/**
 * Zips the two index-aligned input arrays back into (activityId, archiveId)
 * rows. Keeping the arrays as whole-statement parameters is what makes the SQL text
 * constant so it can be prepared once.
 */
const selectPairedIdsCTE = (qx: QueryExecutor) =>
	qx.$with('select_paired_ids_cte').as(
		qx
			.select({
				activityId: sql<string>`p.activity_id`.as('activity_id'),
				archiveId: sql<bigint>`p.archive_id`.as('archive_id'),
			})
			.from(
				/**
				 * unnest zips multiple arrays positionally; a set-returning function is a valid
				 * FROM item, so no nested select is needed. No drizzle builder exists for SRFs.
				 */
				sql`unnest(${sql.placeholder('activityIds')}::uuid[], ${sql.placeholder('archiveIds')}::bigint[]) AS p(activity_id, archive_id)`,
			),
	)

/**
 * One row per affected ban holding the ids to remove and their archive
 * ids. The aggregation is required because Postgres applies an UPDATE ... FROM once
 * per target row even when several join rows match. A ban referencing multiple
 * archived activities must fold all of them into a single update or lose all but one.
 *
 * The join fans out per pair row (not per array element), so addedIds holds each
 * archive id at most once even if a ban's activityIds contained an id twice. Such
 * duplicates only affect removal, where every occurrence drops out.
 */
const selectMatchedBansCTE = (qx: QueryExecutor) => {
	const pairs = selectPairedIdsCTE(qx)

	return qx.$with('select_matched_bans_cte').as(
		qx
			.select({
				banId: bans.id,
				removedIds: sql<string[]>`array_agg(${pairs.activityId})`.as('removed_ids'),
				addedIds: sql<bigint[]>`array_agg(${pairs.archiveId})`.as('added_ids'),
			})
			.from(bans)
			.innerJoin(pairs, sql`${bans.activityIds} @> ARRAY[${pairs.activityId}]`)
			.groupBy(bans.id),
	)
}

/** Archive-twin counterpart of {@link selectMatchedBansCTE}, same folding per archived ban */
const selectMatchedBansArchiveCTE = (qx: QueryExecutor) => {
	const pairs = selectPairedIdsCTE(qx)

	return qx.$with('select_matched_bans_archive_cte').as(
		qx
			.select({
				/** Archive twins share `id` over time; `archiveId` is the unique key */
				banArchiveId: bansArchive.archiveId,
				removedIds: sql<string[]>`array_agg(${pairs.activityId})`.as('removed_ids'),
				addedIds: sql<bigint[]>`array_agg(${pairs.archiveId})`.as('added_ids'),
			})
			.from(bansArchive)
			.innerJoin(pairs, sql`${bansArchive.activityIds} @> ARRAY[${pairs.activityId}]`)
			.groupBy(bansArchive.archiveId),
	)
}

/**
 * Locks active bans whose activityIds reference any archived activity id, in
 * deterministic id order, before the retention update statement. The lock waits
 * on a concurrent logging reset happen here; the update below recomputes its
 * matched rows in a fresh statement against the post-wait row version.
 */
export const lockBansForArchivedActivities = createPreparedQuery({
	vSchema: V.ByActivityAndArchiveIds,
	stmtFn: (qx) => {
		const pairs = selectPairedIdsCTE(qx)

		return qx
			.with(pairs)
			.select({id: bans.id})
			.from(bans)
			.where(
				sql`EXISTS (
					SELECT 1 FROM ${pairs}
					WHERE ${bans.activityIds} @> ARRAY[${pairs.activityId}]
				)`,
			)
			.orderBy(bans.id)
			.for('update')
			.prepare('bans_lock_for_archived_activities')
	},
})

/**
 * Archive-twin counterpart of {@link lockBansForArchivedActivities}, locking by
 * archiveId in deterministic order before the archive update statement.
 */
export const lockArchiveBansForArchivedActivities = createPreparedQuery({
	vSchema: V.ByActivityAndArchiveIds,
	stmtFn: (qx) => {
		const pairs = selectPairedIdsCTE(qx)

		return qx
			.with(pairs)
			.select({archiveId: bansArchive.archiveId})
			.from(bansArchive)
			.where(
				sql`EXISTS (
					SELECT 1 FROM ${pairs}
					WHERE ${bansArchive.activityIds} @> ARRAY[${pairs.activityId}]
				)`,
			)
			.orderBy(bansArchive.archiveId)
			.for('update')
			.prepare('bans_archive_lock_for_archived_activities')
	},
})

/**
 * Re-points every ban that references any of the given archived activities in one
 * set-based statement: removes the archived ids from activityIds and appends the
 * matching archive ids to activitiesArchiveIds. Callers lock matched rows first
 * via {@link lockBansForArchivedActivities}; this statement recomputes its
 * matched CTE against the fresh snapshot after any lock wait.
 *
 * Used by the activities archive cascade (see archiveManyOldByCutoff), where it replaces
 * one UPDATE-per-archived-row with a single statement whose cost scales with the number
 * of affected bans instead of the number of archived rows.
 *
 * Composes {@link selectPairedIdsCTE} and {@link selectMatchedBansCTE}, then
 * applies each matched ban's removals and additions in one update.
 */
export const updateBansForArchivedActivities = createPreparedQuery({
	vSchema: V.ByActivityAndArchiveIds,
	stmtFn: (qx) => {
		const pairs = selectPairedIdsCTE(qx)
		const matched = selectMatchedBansCTE(qx)

		return qx
			.with(pairs, matched)
			.update(bans)
			.set({
				/** Array difference: keep this ban's activity ids that were not archived */
				activityIds: sql`COALESCE((
						SELECT array_agg(a.id ORDER BY a.ord)
						FROM unnest(${bans.activityIds}) WITH ORDINALITY AS a(id, ord)
						WHERE NOT (a.id = ANY(${matched.removedIds}))
					), '{}')`,
				activitiesArchiveIds: sql`${bans.activitiesArchiveIds} || ${matched.addedIds}`,
			})
			.from(matched)
			.where(eq(bans.id, matched.banId))
			.prepare('bans_update_for_archived_activities')
	},
})

/**
 * Archive-twin counterpart of {@link updateBansForArchivedActivities}: re-points
 * archived bans (such as a ban merged away by a User restore) so their audit
 * references stay valid when retention archives the activities they mention.
 */
export const archiveUpdateBansForArchivedActivities = createPreparedQuery({
	vSchema: V.ByActivityAndArchiveIds,
	stmtFn: (qx) => {
		const pairs = selectPairedIdsCTE(qx)
		const matched = selectMatchedBansArchiveCTE(qx)

		return qx
			.with(pairs, matched)
			.update(bansArchive)
			.set({
				/** Array difference: keep this ban's activity ids that were not archived */
				activityIds: sql`COALESCE((
						SELECT array_agg(a.id ORDER BY a.ord)
						FROM unnest(${bansArchive.activityIds}) WITH ORDINALITY AS a(id, ord)
						WHERE NOT (a.id = ANY(${matched.removedIds}))
					), '{}')`,
				activitiesArchiveIds: sql`${bansArchive.activitiesArchiveIds} || ${matched.addedIds}`,
			})
			.from(matched)
			.where(eq(bansArchive.archiveId, matched.banArchiveId))
			.prepare('bans_archive_update_for_archived_activities')
	},
})
