import {EffectDrizzleQueryError} from 'drizzle-orm/effect-core'
import {Cause, Effect, Exit, Schema} from 'effect'

import {captureEvaluatedAt} from '#/db/helpers/evaluated-at-fns.ts'
import {ipNetwork} from '#/db/helpers/ip-network.ts'
import {lockScopeKey, lockScopes} from '#/db/helpers/lock-scopes-fns.ts'
import type {Tx} from '#/db/helpers/types.ts'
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
import type {CurrentBansAndExcessiveActivitiesRows} from '#/db/ops/_current-bans-and-excessive-activities.ts'

import {extractPgError, extractPgErrorMessage} from './_extract-pg-error.ts'
import {retryTransientDb} from './_retry.ts'
import {AuthAttemptAllowanceError} from './auth-attempt-allowance-error.ts'
import {calculatePenaltySeconds} from './bans/penalty-time.ts'
import {extractErrorProps, isOpsError} from './ops-error.ts'
import {RateLimitError} from './rate-limit-error.ts'

/**
 * The activities anonId/userId columns are FKs to the active anons/users tables,
 * but a token or session can outlive its row (retirement archives it). Resolution
 * runs inside the retry transaction after a constraint failure proves a target
 * may have moved, locking the active row first and the newest archive row
 * behind it: a live entity keeps its id; a retired one is re-pointed to its
 * archive id so the ARCHIVED_* ban scopes still apply; an unknown id populates
 * neither column. Active locks serialize with removal/restore, and a restore
 * locking the archive row either commits first (the recheck keeps the active
 * id) or waits and its cascade re-points an archived-target activity. The
 * resolver runs in the same transaction as the insert, so a target cannot move
 * again between resolution and the activity row. Attribution is derived after
 * resolution, so moved targets lose no scope row and absent targets gain none.
 */
const resolveActivityEntities = Effect.fn('resolveActivityEntities')(function* (
	input: ActivityInsertInput,
	tx: Tx,
) {
	const {anonId, anonsArchiveId, userId, usersArchiveId} = input

	const data = {anonId, anonsArchiveId, userId, usersArchiveId}

	if (anonId && !anonsArchiveId) {
		const [active] = yield* anonsQueries.lockActiveForKeyShare({id: anonId}, tx)

		if (active) {
			data.anonsArchiveId = null
		} else {
			const [archived] = yield* anonsQueries.lockArchiveForShare({id: anonId}, tx)

			if (archived) {
				/** Recheck after the archive-row lock wait; an active row wins if one appeared. */
				const [reactivated] = yield* anonsQueries.lockActiveForKeyShare({id: anonId}, tx)

				if (reactivated) data.anonsArchiveId = null
				else {
					data.anonId = null
					data.anonsArchiveId = archived.archiveId
				}
			} else {
				data.anonId = null
				data.anonsArchiveId = null
			}
		}
	}

	if (userId && !usersArchiveId) {
		const [active] = yield* usersQueries.lockActiveForKeyShare({id: userId}, tx)

		if (active) {
			data.usersArchiveId = null
		} else {
			const [archived] = yield* usersQueries.lockArchiveForShare({id: userId}, tx)

			if (archived) {
				/**
				 * Restore locks the archive row before re-inserting the User, so
				 * after waiting on it a committed restore is visible here. Keep
				 * the active id rather than logging against the archive twin.
				 */
				const [restored] = yield* usersQueries.lockActiveForKeyShare({id: userId}, tx)

				if (restored) data.usersArchiveId = null
				else {
					data.userId = null
					data.usersArchiveId = archived.archiveId
				}
			} else {
				data.userId = null
				data.usersArchiveId = null
			}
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
 * Builds a ban insert from a threshold row. `totalWeight` is already the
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
 * Records an activity and applies its ban consequences atomically. The fresh
 * in-transaction query includes the just-inserted weight; a new ban normally
 * stores that total. When the logged error was already refused before logging,
 * its own weight is excluded so the new ban stores the window total before
 * this activity, matching formatBanCooldownMessage's prediction.
 */
const logActivityAndHandleBans = Effect.fn('logActivityAndHandleBans')(function* (
	input: ActivityInsertInput,
	{
		includeActivityWeightInNewBan,
		countTowardUserBan,
	}: {includeActivityWeightInNewBan: boolean; countTowardUserBan: boolean},
) {
	const db = yield* DB

	/** Writes one activity and its ban consequences inside the caller’s transaction. */
	const recordActivity = (resolvedInput: ActivityInsertInput, tx: Tx) =>
		Effect.gen(function* () {
			/** The one derived key: the row and every ban from it share it */
			const activityIpNetwork = ipNetwork(resolvedInput.ipAddress)
			const applicableBanScopes = getApplicableBanScopes(resolvedInput, countTowardUserBan)
			const {failedCredential, userId, anonId, anonsArchiveId, usersArchiveId} = resolvedInput

			/**
			 * An activity only extends or creates bans for scopes whose weight it
			 * counts toward: the target must be present and, for USER, the invocation
			 * opted in. An unrelated target must not compound another scope’s penalty
			 * through denial logging. Deriving lock keys from the same table covers
			 * every contributing target without a second hand-maintained list.
			 */
			const banTargets: Record<BanScope, string | null> = {
				IP_ADDRESS: activityIpNetwork,
				USER: countTowardUserBan && userId != null ? userId : null,
				ANON: anonId ?? null,
				FAILED_CREDENTIAL: failedCredential ?? null,
				ARCHIVED_USER: countTowardUserBan && usersArchiveId != null ? String(usersArchiveId) : null,
				ARCHIVED_ANON: anonsArchiveId != null ? String(anonsArchiveId) : null,
			}

			const countsTowardBanScope = (scope: BanScope) => banTargets[scope] !== null

			const targetInput = {
				ipNetwork: activityIpNetwork,
				failedCredential: failedCredential ?? null,
				userId: countTowardUserBan ? (userId ?? null) : null,
				anonId: anonId ?? null,
				usersArchiveId: countTowardUserBan ? (usersArchiveId ?? null) : null,
				anonsArchiveId: anonsArchiveId ?? null,
			}

			/**
			 * Serialize per implicated ban target before writing anything. Sorted keys
			 * keep concurrent loggers touching overlapping scopes in deterministic order.
			 */
			const banTargetLockKeys = Object.entries(banTargets).flatMap(([scope, target]) =>
				target === null ? [] : [lockScopeKey('ban_target', scope, target)],
			)

			yield* lockScopes(banTargetLockKeys, tx)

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

			/**
			 * Lock every existing matching ban row — including expired rows — after
			 * the activity insert has taken FK KEY SHARE locks on parent entities and
			 * before the fresh ban read and evaluatedAt capture. Removal/retirement
			 * locks the parent entity FOR UPDATE before cascading to bans, so taking
			 * ban rows first would invert that order and deadlock against the cascade.
			 * This also keeps retention row waits out of the post-capture statements.
			 */
			yield* bansQueries.lockByTargetsForUpdate(targetInput, tx)

			/**
			 * Logging queries fresh for only the scopes this activity counts toward:
			 * auth activity excludes USER, so it never checks or weights USER bans.
			 * The query runs inside this transaction and includes the just-inserted
			 * activity.
			 */
			const currentBansAndExcessiveActivities =
				yield* activitiesBansQueries.selectCurrentBansAndExcessiveActivitiesByTargets(
					targetInput,
					tx,
				)

			const extendableBans: Array<{id: string; scope: BanScope}> = []
			const existingBansScopes = new Set<BanScope>()

			for (const banRow of currentBansAndExcessiveActivities) {
				const {id, scope, source} = banRow

				// active_bans should always have an id, the extra check prevents typescript errors
				if (source === 'active_bans' && id !== null) {
					existingBansScopes.add(scope)

					if (!countsTowardBanScope(scope)) continue

					extendableBans.push({id, scope})
				}
			}

			/**
			 * The existing matching ban rows were locked above. Run the bundled
			 * extension statement; racing extensions converge because
			 * extendMany keeps the larger penalty via GREATEST, and it filters expired
			 * ids so an expired ban is never resurrected. This runs before choosing new
			 * bans: if a row expired between the fresh lookup and this statement, its
			 * scope is not extended and the threshold row below creates/resets a ban
			 * in the same transaction instead of leaving the crossing unenforced.
			 */
			const extendedIds = new Set<string>()

			const extendableIds = extendableBans.map((ban) => ban.id)

			/**
			 * All waits that can change the ban evaluation are finished here: target
			 * advisory locks were claimed at entry, the activity insert and its entity
			 * FK locks completed, and matching ban rows were locked before the fresh
			 * lookup. Capture one evaluation time for both the extension and the
			 * new-ban write.
			 */
			const evaluatedAt = yield* captureEvaluatedAt(tx)

			if (extendableIds.length) {
				const extended = yield* bansQueries.extendMany(
					{ids: extendableIds, activityId, weightDelta, evaluatedAt},
					tx,
				)

				for (const ban of extended) extendedIds.add(ban.id)
			}

			const extendedScopes = new Set<BanScope>()

			for (const ban of extendableBans) if (extendedIds.has(ban.id)) extendedScopes.add(ban.scope)

			const newBans = currentBansAndExcessiveActivities.filter(
				(banRow) =>
					banRow.source === 'excessive_activities' &&
					countsTowardBanScope(banRow.scope) &&
					(!existingBansScopes.has(banRow.scope) || !extendedScopes.has(banRow.scope)),
			)

			/**
			 * New bans need their window's activity ids as audit references; the
			 * pre-check no longer ships id arrays (they can grow unbounded under
			 * repeated denials), so they are fetched here, once per new ban, on
			 * the rare threshold-crossing path only. Each scope fetches its own
			 * attributed activity, so evidence stays scope-scoped.
			 *
			 * The fresh aggregate already includes the just-inserted weight, so
			 * most activities store that total. When the logged error was
			 * already refused before logging, subtract this activity's weight so
			 * the new ban stores the earlier window total matching
			 * formatBanCooldownMessage's prediction.
			 */
			if (newBans.length) {
				const payloads = yield* Effect.forEach(newBans, (ban) =>
					Effect.gen(function* () {
						let totalWeight = ban.totalWeight

						if (!includeActivityWeightInNewBan) totalWeight -= weightDelta

						const activityIds =
							(yield* activitiesBansQueries.selectActivityIdsByTarget(toTargetInput(ban), tx))[0]
								?.activityIds ?? []

						return {
							...toBanInsert({...ban, totalWeight}),
							activityIds,
						}
					}),
				)

				yield* bansQueries.insertOrMergeMany(
					{
						/**
						 * SAFETY: the row's scope is a plain enum, not a discriminant, so TS
						 * cannot see which Insert variant each payload matches; the schema
						 * decodes it at runtime (same VSchema-narrowing limitation as query-fns.ts)
						 */
						bans: payloads as (typeof BansInsertMany)['Encoded'],
						activityWeight: weightDelta,
						evaluatedAt,
					},
					tx,
				)
			}

			return rowData
		})

	const attempt = (candidate: ActivityInsertInput) =>
		db.transaction((tx) => recordActivity(candidate, tx))

	/**
	 * A concurrent retirement can archive the anon or user between op execution
	 * and the insert, violating the FK. Only a constraint failure on an input that
	 * carries entity ids is resolvable: re-check the target rows, and if one
	 * actually moved, re-run the transaction once against the resolved ids.
	 * Resolution and insertion share one transaction so locked targets cannot
	 * move again before the insert; unchanged targets propagate the original
	 * error. Everything else propagates unchanged.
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

				return yield* db.transaction((tx) =>
					Effect.gen(function* () {
						const resolved = yield* resolveActivityEntities(input, tx)

						/** Targets unchanged, so the constraint failure was not an entity-target race. Propagate */
						const moved =
							(resolved.anonId ?? null) !== (input.anonId ?? null) ||
							(resolved.anonsArchiveId ?? null) !== (input.anonsArchiveId ?? null) ||
							(resolved.userId ?? null) !== (input.userId ?? null) ||
							(resolved.usersArchiveId ?? null) !== (input.usersArchiveId ?? null)

						if (!moved) return yield* error

						return yield* recordActivity({...input, ...resolved}, tx)
					}),
				)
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

		/**
		 * Control failures returned before their failed activity is logged. A
		 * RateLimitError's wait was computed from the window total before this
		 * activity; AuthAttemptAllowanceError has weight 0, so excluding it is a
		 * no-op there and keeps the rule uniform.
		 */
		const includeActivityWeightInNewBan =
			!Schema.is(RateLimitError)(error) && !Schema.is(AuthAttemptAllowanceError)(error)

		return yield* logActivityAndHandleBans(
			{
				...error.activity,
				...passThrough,
				success: false,
			},
			{
				includeActivityWeightInNewBan,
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
			{includeActivityWeightInNewBan: true, countTowardUserBan},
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
		{includeActivityWeightInNewBan: true, countTowardUserBan},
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
		{includeActivityWeightInNewBan: true, countTowardUserBan},
	)
})
