import {EffectDrizzleQueryError} from 'drizzle-orm/effect-core'
import {Cause, Effect, Exit, Option, Ref, Schema} from 'effect'

import {ipNetwork} from '#/db/helpers/ip-network.ts'
import {DB} from '#/db/index.ts'
import * as activitiesBansQueries from '#/db/models/activities---bans/queries.ts'
import {
	type AttributedBanScope,
	type BanScope,
	ByManyActivityTargets,
} from '#/db/models/activities---bans/validations.ts'
import {ACTIVITIES_BASELINE_WEIGHT} from '#/db/models/activities/consts.ts'
import * as activitiesQueries from '#/db/models/activities/queries.ts'
import type {InsertPayload as ActivitiesInsert} from '#/db/models/activities/validations.ts'
import * as anonsQueries from '#/db/models/anons/queries.ts'
import * as bansQueries from '#/db/models/bans/queries.ts'
import type {InsertMany as BansInsertMany} from '#/db/models/bans/validations.ts'
import * as usersQueries from '#/db/models/users/queries.ts'
import {
	CurrentBansAndExcessiveActivities,
	type CurrentBansAndExcessiveActivitiesCtx,
	type CurrentBansAndExcessiveActivitiesRows,
} from '#/db/ops/_current-bans-and-excessive-activities.ts'

import {extractPgError, extractPgErrorMessage} from './_extract-pg-error.ts'
import {retryTransientDb} from './_retry.ts'
import {AuthAttemptAllowanceError} from './auth-attempt-allowance-error.ts'
import {calculatePenaltySeconds} from './bans/penalty-time.ts'
import {extractErrorProps, isOpsError} from './ops-error.ts'
import {RateLimitError} from './rate-limit-error.ts'

/**
 * The activities anonId/userId columns are FKs to the active anons/users tables,
 * but a token or session can outlive its row (retirement archives it). Resolution
 * runs only after a constraint failure proves a target may have moved: a live
 * entity keeps its id; a retired one is re-pointed to its archive id so the
 * ARCHIVED_* ban scopes still apply; an unknown id populates neither column.
 * Attribution is derived after resolution, so moved targets lose no scope row
 * and absent targets gain none.
 */
const resolveActivityEntities = Effect.fn('resolveActivityEntities')(function* (
	input: ActivityInsertInput,
) {
	const {anonId, anonsArchiveId, userId, usersArchiveId} = input

	const data = {anonId, anonsArchiveId, userId, usersArchiveId}

	if (anonId && !anonsArchiveId) {
		const [active] = yield* anonsQueries.select({id: anonId})

		if (active) {
			data.anonsArchiveId = null
		} else {
			const [archived] = yield* anonsQueries.archiveSelectByActiveId({id: anonId})
			data.anonId = null
			data.anonsArchiveId = archived?.archiveId ?? null
		}
	}

	if (userId && !usersArchiveId) {
		const [active] = yield* usersQueries.select({id: userId})

		if (active) {
			data.usersArchiveId = null
		} else {
			const [archived] = yield* usersQueries.archiveSelectByActiveId({id: userId})
			data.userId = null
			data.usersArchiveId = archived?.archiveId ?? null
		}
	}

	return data
})

/**
 * Ban scopes this activity's weight counts toward: IP always, credential and
 * Anon when their targets are present, and User only when opted in with a
 * User target.
 */
const getApplicableBanScopes = (
	input: ActivityInsertInput,
	countTowardUserBan: boolean,
): AttributedBanScope[] => {
	const scopes: AttributedBanScope[] = ['IP_ADDRESS']

	if (input.failedCredential != null) scopes.push('FAILED_CREDENTIAL')

	if (input.anonId != null || input.anonsArchiveId != null) scopes.push('ANON')

	if (countTowardUserBan && (input.userId != null || input.usersArchiveId != null))
		scopes.push('USER')

	return scopes
}

type ActivityInsertInput = (typeof ActivitiesInsert)['Encoded']

type CurrentBansAndExcessiveActivitiesRow = CurrentBansAndExcessiveActivitiesRows[number]

/**
 * Builds a ban insert from a threshold row. For a denial refusal the seed
 * excludes the refusal's own weight on purpose, matching
 * formatBanCooldownMessage's prediction; any other logged activity passes the
 * seed with the just-inserted weight accounted for. `totalWeight` is already the
 * schema’s bigint, so penalty math and storage stay in bigint without a string
 * round-trip.
 */
const toBanInsert = ({
	scope,
	ipNetwork: targetIpNetwork,
	failedCredential,
	userId,
	anonId,
	usersArchiveId,
	anonsArchiveId,
	totalWeight,
}: CurrentBansAndExcessiveActivitiesRow) => ({
	scope,
	ipNetwork: targetIpNetwork,
	failedCredential,
	userId,
	anonId,
	usersArchiveId,
	anonsArchiveId,
	penaltySeconds: calculatePenaltySeconds(totalWeight),
	totalWeight,
})

/** Keeps only the scope's target; ipNetwork is null when it is not the chosen scope. */
const toTargetInput = ({
	scope,
	ipNetwork: targetIpNetwork,
	failedCredential,
	userId,
	anonId,
	usersArchiveId,
	anonsArchiveId,
}: CurrentBansAndExcessiveActivitiesRow): (typeof ByManyActivityTargets)['Encoded'] => ({
	/** Absent targets are undefined; ipNetwork must be null because the query binds it. */
	ipNetwork: scope === 'IP_ADDRESS' ? (targetIpNetwork ?? null) : null,
	failedCredential: scope === 'FAILED_CREDENTIAL' ? (failedCredential ?? undefined) : undefined,
	userId: scope === 'USER' ? (userId ?? undefined) : undefined,
	anonId: scope === 'ANON' ? (anonId ?? undefined) : undefined,
	usersArchiveId: scope === 'ARCHIVED_USER' ? (usersArchiveId ?? undefined) : undefined,
	anonsArchiveId: scope === 'ARCHIVED_ANON' ? (anonsArchiveId ?? undefined) : undefined,
})

/**
 * Records an activity and applies its ban consequences atomically, reusing a
 * pre-check snapshot when the caller provided one.
 *
 * A prefetched snapshot predates this activity. A non-denial seed below adds
 * the just-inserted weight; a denial refusal's weight is intentionally omitted
 * (`includeActivityWeightInPrefetchedSeed: false`) so the new-ban duration
 * matches formatBanCooldownMessage's prediction.
 */
const logActivityAndHandleBans = Effect.fn('logActivityAndHandleBans')(function* (
	input: ActivityInsertInput,
	{
		includeActivityWeightInPrefetchedSeed,
		countTowardUserBan,
	}: {includeActivityWeightInPrefetchedSeed: boolean; countTowardUserBan: boolean},
) {
	const db = yield* DB

	// Rows stashed by checkCurrentBansAndExcessiveActivities, or null when the
	// caller ran no pre-check and the union below must run fresh.
	const prefetchedRows: CurrentBansAndExcessiveActivitiesCtx = yield* Effect.serviceOption(
		CurrentBansAndExcessiveActivities,
	).pipe(
		Effect.flatMap(
			Option.match({
				onNone: () => Effect.succeed<CurrentBansAndExcessiveActivitiesCtx>(null),
				onSome: (prefetchedRowsRef) => Ref.getAndSet(prefetchedRowsRef, null),
			}),
		),
	)

	const attempt = (resolvedInput: ActivityInsertInput) =>
		db.transaction((tx) =>
			Effect.gen(function* () {
				/** The one derived key: the row and every ban from it share it */
				const activityIpNetwork = ipNetwork(resolvedInput.ipAddress)
				const applicableBanScopes = getApplicableBanScopes(resolvedInput, countTowardUserBan)

				const [rowData] = yield* activitiesQueries.insert(
					{...resolvedInput, ipNetwork: activityIpNetwork},
					tx,
				)

				// should be unreachable, drizzle throws on failed insert but it makes the linter happy
				if (!rowData) return yield* Effect.die(new Error('Problem inserting activity'))

				const {id: activityId, weight} = rowData
				const weightDelta = BigInt(weight)

				yield* activitiesBansQueries.insertActivityBanScopes(
					applicableBanScopes.map((scope) => ({activityId, scope})),
					tx,
				)

				const {failedCredential, userId, anonId, anonsArchiveId, usersArchiveId} = resolvedInput

				/**
				 * An activity only extends or creates bans for scopes whose weight
				 * it counts toward: the target must be present and User scope must
				 * be opted in. The lookup above intentionally matches more bans
				 * than that. Sign-ins inspect credential scope even though denials
				 * never carry failedCredential, so each match gets this check.
				 *
				 * This prevents denied requests from compounding an unrelated ban's
				 * penalty indefinitely.
				 */
				const countsTowardBanScope = {
					IP_ADDRESS: true,
					USER: countTowardUserBan && userId != null,
					ANON: anonId != null,
					FAILED_CREDENTIAL: failedCredential != null,
					ARCHIVED_USER: countTowardUserBan && usersArchiveId != null,
					ARCHIVED_ANON: anonsArchiveId != null,
				} satisfies Record<BanScope, boolean>

				const usedPrefetchedSnapshot = prefetchedRows !== null

				/**
				 * Fresh logging queries only the scopes this activity counts toward:
				 * auth activity excludes USER, so its fresh path never checks or
				 * weights USER bans. A prefetched snapshot already covers them.
				 */
				const currentBansAndExcessiveActivities =
					prefetchedRows ??
					(yield* activitiesBansQueries.selectCurrentBansAndExcessiveActivitiesByTargets(
						{
							ipNetwork: activityIpNetwork,
							failedCredential: failedCredential ?? null,
							userId: countTowardUserBan ? (userId ?? null) : null,
							anonId: anonId ?? null,
							usersArchiveId: countTowardUserBan ? (usersArchiveId ?? null) : null,
							anonsArchiveId: anonsArchiveId ?? null,
						},
						tx,
					))

				const extendableBanIds: string[] = []

				const existingBansScopes = new Set<BanScope>()

				for (const banRow of currentBansAndExcessiveActivities) {
					const {id, scope, source} = banRow

					// active_bans should always have an id, the extra check prevents typescript errors
					if (source === 'active_bans' && id !== null) {
						existingBansScopes.add(scope)

						if (!countsTowardBanScope[scope]) continue

						extendableBanIds.push(id)
					}
				}

				/**
				 * One bundled statement extends every implicated ban.
				 *
				 * With prefetched rows this works from a pre-op snapshot: a ban
				 * created after it was taken is missed this attempt and extended
				 * by the next logged activity, and a ban that expired in between
				 * is never resurrected because extendMany filters expired ids.
				 * Racing extensions converge either way, since extendMany keeps
				 * the larger penalty via GREATEST.
				 */
				const extendBansEffect = extendableBanIds.length
					? bansQueries.extendMany({ids: extendableBanIds, activityId, weightDelta}, tx)
					: undefined

				const newBans = currentBansAndExcessiveActivities.filter(
					(banRow) =>
						banRow.source === 'excessive_activities' &&
						!existingBansScopes.has(banRow.scope) &&
						countsTowardBanScope[banRow.scope],
				)

				/**
				 * New bans need their window's activity ids as audit references; the
				 * pre-check no longer ships id arrays (they can grow unbounded under
				 * repeated denials), so they are fetched here, once per new ban, on
				 * the rare threshold-crossing path only. Each scope fetches its own
				 * attributed activity, so evidence stays scope-scoped.
				 *
				 * The fresh aggregate already includes the just-inserted weight; a
				 * prefetched snapshot does not. Non-denial seeds therefore add the
				 * weight only on the prefetched path and keep the fresh total as-is.
				 * Denial refusals do the inverse: both paths seed from the pre-refusal
				 * window total so the ban duration matches formatBanCooldownMessage's
				 * prediction.
				 *
				 * A threshold crossing caused by this activity alone still surfaces one
				 * attempt later on a prefetched path: the snapshot has no excessive row
				 * for it yet, and the next request's pre-check sees the activity and
				 * rejects there.
				 */
				const bansInsertEffect = newBans.length
					? Effect.forEach(newBans, (ban) =>
							Effect.gen(function* () {
								let totalWeight = ban.totalWeight

								if (usedPrefetchedSnapshot) {
									if (includeActivityWeightInPrefetchedSeed) totalWeight += weightDelta
								} else if (!includeActivityWeightInPrefetchedSeed) {
									totalWeight -= weightDelta
								}

								const activityIds =
									(yield* activitiesBansQueries.selectActivityIdsByTarget(
										toTargetInput(ban),
										tx,
									))[0]?.activityIds ?? []

								return {
									...toBanInsert({...ban, totalWeight}),
									activityIds,
								}
							}),
						).pipe(
							Effect.flatMap((payloads) =>
								bansQueries.insertOrMergeMany(
									/**
									 * SAFETY: the row's scope is a plain enum, not a discriminant, so TS
									 * cannot see which Insert variant each payload matches; the schema
									 * decodes it at runtime (same VSchema-narrowing limitation as query-fns.ts)
									 */
									payloads as (typeof BansInsertMany)['Encoded'],
									tx,
								),
							),
						)
					: undefined

				yield* Effect.all(
					[extendBansEffect, bansInsertEffect].filter((effect) => effect !== undefined),
				)

				return rowData
			}),
		)

	/**
	 * A concurrent retirement can archive the anon or user between op execution
	 * and the insert, violating the FK. Only a constraint failure on an input that
	 * carries entity ids is resolvable: re-check the target rows, and if one
	 * actually moved, re-run the transaction once against the resolved ids.
	 * Everything else propagates unchanged.
	 */
	return yield* attempt(input).pipe(
		Effect.catch((error) =>
			Effect.gen(function* () {
				if (
					(input.anonId == null && input.userId == null) ||
					!Schema.is(EffectDrizzleQueryError)(error) ||
					extractPgError(error) !== 'ConstraintError'
				)
					return yield* error

				const resolved = yield* resolveActivityEntities(input)

				/** Targets unchanged, so the constraint failure was not an entity-target race. Propagate */
				const moved =
					(resolved.anonId ?? null) !== (input.anonId ?? null) ||
					(resolved.anonsArchiveId ?? null) !== (input.anonsArchiveId ?? null) ||
					(resolved.userId ?? null) !== (input.userId ?? null) ||
					(resolved.usersArchiveId ?? null) !== (input.usersArchiveId ?? null)

				return moved ? yield* attempt({...input, ...resolved}) : yield* error
			}),
		),
		retryTransientDb,
		Effect.onExitIf(Exit.isFailure, (exit) =>
			Exit.match(exit, {
				onSuccess: () => Effect.void,
				/** Pure interruptions are not a lost record, so no telemetry */
				onFailure: (cause) =>
					Cause.hasInterruptsOnly(cause)
						? Effect.void
						: Effect.logError('Activity logging failed', {
								label: input.label,
								failure: extractErrorProps(cause),
							}),
			}),
		),
	)
})

/**
 * Logs a given error as a failed activity.
 * Automatically formats unknown errors for safe database entry.
 *
 * If the activity row cannot be written, this effect fails; the ops wrapper
 * swallows that failure (the structured error log is already emitted here) so
 * the op's own failure is never masked by its activity record.
 */
export const logFailedActivity = Effect.fn('logFailedActivity')(function* ({
	error,
	weight,
	countTowardUserBan = false,
	...passThrough
}: {
	error: unknown
	label: ActivityInsertInput['label']
	ipAddress: ActivityInsertInput['ipAddress']
	/**
	 * Count the logged activity toward the USER ban when it carries a User or
	 * archived User target. Off by default: auth activity never feeds a USER ban.
	 */
	countTowardUserBan?: boolean
	/**
	 * Overrides the baseline weight for the UNKNOWN branch. The wrapper's defect
	 * path always lands here, passing a full Cause and 0. Server-side
	 * defects are not user behavior and must not feed ban thresholds. An
	 * ops error always keeps its own weight.
	 */
	weight?: number
}) {
	if (isOpsError(error)) {
		yield* Effect.logDebug('Ops Error', error)

		const isDenialRefusal =
			Schema.is(RateLimitError)(error) || Schema.is(AuthAttemptAllowanceError)(error)

		return yield* logActivityAndHandleBans(
			{
				...error.activity,
				...passThrough,
				success: false,
			},
			{
				includeActivityWeightInPrefetchedSeed: !isDenialRefusal,
				countTowardUserBan,
			},
		)
	}

	if (Schema.is(EffectDrizzleQueryError)(error)) {
		/**
		 * Parameters can embed hashes and credentials, so never persist them.
		 * Drizzle's own `message` getter embeds the params too, so it is excluded;
		 * `extractPgErrorMessage` returns the driver's generic summary instead.
		 * The query text is static SQL with placeholders only.
		 */
		const {name, query} = error
		const message = extractPgErrorMessage(error)

		yield* Effect.logError('Database query failed', {
			name,
			query,
			message,
		})

		return yield* logActivityAndHandleBans(
			{
				...passThrough,
				success: false,
				failureCause: 'DRIZZLE_QUERY_ERROR',
				meta: {
					name,
					query,
					message,
				},
				weight: ACTIVITIES_BASELINE_WEIGHT,
			},
			{includeActivityWeightInPrefetchedSeed: true, countTowardUserBan},
		)
	}

	yield* Effect.logDebug('Unknown Error', error)

	const errorProps = extractErrorProps(error)

	return yield* logActivityAndHandleBans(
		{
			...passThrough,
			success: false,
			failureCause: 'UNKNOWN',
			meta: errorProps,
			weight: weight ?? ACTIVITIES_BASELINE_WEIGHT,
		},
		{includeActivityWeightInPrefetchedSeed: true, countTowardUserBan},
	)
})

/**
 * Logs a given activity as a success.
 *
 * If the activity row cannot be written, this effect fails; the ops wrapper
 * swallows that failure (the structured error log is already emitted here) so
 * a committed mutation is never misreported as failed.
 */
export const logSuccessfulActivity = Effect.fn('logSuccessfulActivity')(function* (
	input: Omit<Extract<ActivityInsertInput, {success: true}>, 'success'>,
	{countTowardUserBan = false}: {countTowardUserBan?: boolean} = {},
) {
	return yield* logActivityAndHandleBans(
		{
			...input,
			success: true,
		},
		{includeActivityWeightInPrefetchedSeed: true, countTowardUserBan},
	)
})
