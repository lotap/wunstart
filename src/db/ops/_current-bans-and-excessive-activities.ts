import {Context, Effect, Option, Ref} from 'effect'

import {ipNetwork} from '#/db/helpers/ip-network.ts'
import * as activitiesBansQueries from '#/db/models/activities---bans/queries.ts'
import {ByManyActivityTargets} from '#/db/models/activities---bans/validations.ts'

export type CurrentBansAndExcessiveActivitiesRows = Effect.Success<
	ReturnType<typeof activitiesBansQueries.selectCurrentBansAndExcessiveActivitiesByTargets>
>

export type CurrentBansAndExcessiveActivitiesCtx = CurrentBansAndExcessiveActivitiesRows | null

type PrefetchedRowsRef = Ref.Ref<CurrentBansAndExcessiveActivitiesCtx>

/**
 * Request-scoped carrier for a ban pre-check result.
 *
 * Several credential ops must run selectCurrentBansAndExcessiveActivitiesByTargets BEFORE
 * deciding whether to proceed (the reject/allow decision precedes any work).
 * The activity logging that follows would otherwise run the identical 12-arm
 * union again inside its transaction, paying half the ban work per auth
 * attempt twice. {@link checkCurrentBansAndExcessiveActivities} stashes the
 * rows in the service's `prefetchedRowsRef`; `logActivityAndHandleBans` pulls
 * and clears them when it runs.
 *
 * The prefetchedRowsRef is created fresh per op invocation and provided by createOpsFn,
 * so values never leak across requests or fibers. Rows are a snapshot taken
 * before the op's own activity exists. Logging filters new bans to the scopes
 * the activity implicates, adds the activity's weight to a prefetched non-denial
 * seed (a fresh aggregate already includes it), and omits a denial refusal's
 * weight on either path (subtracting it from a fresh aggregate) so the seed
 * matches formatBanCooldownMessage's prediction; a threshold crossing caused by
 * the activity alone still surfaces on the next attempt (see
 * logActivityAndHandleBans).
 *
 * This is intentionally a Ref-carrying service rather than a behavior
 * interface or a `Context.Reference`: the rows are one-shot, invocation-local
 * state handed from an op body to its own logging, not a lookupable value
 * (a Reference's default would be shared across concurrent requests) and not
 * part of the public API.
 */
export class CurrentBansAndExcessiveActivities extends Context.Service<
	CurrentBansAndExcessiveActivities,
	PrefetchedRowsRef
>()('ops.CurrentBansAndExcessiveActivities') {}

/** Pre-check targets: the raw request address, as every op receives it */
type BanCheckTargets = Omit<(typeof ByManyActivityTargets)['Encoded'], 'ipNetwork'> & {
	ipAddress?: string | null
}

/** Stashes pre-check rows for this invocation's activity logging, when a wrapper provided the service. */
export const stashCurrentBansAndExcessiveActivitiesRows = (
	rows: CurrentBansAndExcessiveActivitiesRows,
) =>
	Effect.gen(function* () {
		const prefetchedRowsRef = yield* Effect.serviceOption(CurrentBansAndExcessiveActivities)

		if (Option.isSome(prefetchedRowsRef)) yield* Ref.set(prefetchedRowsRef.value, rows)
	})

/**
 * Runs the ban pre-check for the given targets and stashes its rows so this
 * invocation's activity logging reuses them instead of re-running the union.
 *
 * This is where the request address becomes its network: callers pass the
 * address the boundary resolved, and the query only ever compares `ip_network`.
 */
export const checkCurrentBansAndExcessiveActivities = Effect.fn(
	'checkCurrentBansAndExcessiveActivities',
)(function* ({ipAddress, ...targets}: BanCheckTargets) {
	const rows = yield* activitiesBansQueries.selectCurrentBansAndExcessiveActivitiesByTargets({
		...targets,
		ipNetwork: ipAddress == null ? null : ipNetwork(ipAddress),
	})

	yield* stashCurrentBansAndExcessiveActivitiesRows(rows)

	return rows
})
