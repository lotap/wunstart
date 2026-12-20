import {Effect} from 'effect'

import {ipNetwork} from '#/db/helpers/ip-network.ts'
import * as activitiesBansQueries from '#/db/models/activities---bans/queries.ts'
import {ByManyActivityTargets} from '#/db/models/activities---bans/validations.ts'

export type CurrentBansAndExcessiveActivitiesRows = Effect.Success<
	ReturnType<typeof activitiesBansQueries.selectCurrentBansAndExcessiveActivitiesByTargets>
>

/** Pre-check targets: the raw request address, as every op receives it */
type BanCheckTargets = Omit<(typeof ByManyActivityTargets)['Encoded'], 'ipNetwork'> & {
	ipAddress?: string | null
}

/**
 * Runs the ban enforcement pre-check for the given targets and returns the
 * current active bans and over-threshold activity rows for the caller to
 * refuse on.
 *
 * Activity logging does not reuse these rows: it queries fresh inside its own
 * transaction for every scope the logged activity implicates (see
 * `logActivityAndHandleBans` in `_logging.ts`).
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

	return rows
})
