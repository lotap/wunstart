import {Duration, Effect} from 'effect'

import * as activitiesBansQueries from '#/db/models/activities---bans/queries.ts'

import {buildBanQueryTargets} from './_build-ban-query-targets.ts'
import type {BanQueryInput, ProductBanScope} from './get-ban-states.ts'

export type BanScopeWeight = {
	scope: ProductBanScope
	totalWeight: bigint
}

export type GetBanScopeWeightsInput = BanQueryInput & {
	lookback: Duration.Duration
}

/**
 * Reads attributed activity weight in the active activities table over an
 * explicit caller lookback from the database clock, independently per selected
 * product-ban scope. Archived activities are intentionally excluded. No
 * threshold, fixed window, decay, or ban state is applied; the product action
 * owns those decisions. Returns an explicit zero for each selected scope with
 * no activity in range.
 */
export const getBanScopeWeights = Effect.fn('getBanScopeWeights')(function* ({
	scopes,
	ipAddress,
	userId,
	anonId,
	lookback,
}: GetBanScopeWeightsInput) {
	const lookbackMs = Duration.toMillis(lookback)

	const {scopes: selectedScopes, targets} = yield* buildBanQueryTargets({
		scopes,
		ipAddress,
		userId,
		anonId,
	})

	const rows = yield* activitiesBansQueries.selectActivityWeightsByTargetsForLookback({
		...targets,
		lookbackMs,
	})

	const weightsByScope = new Map(rows.map((row) => [row.scope, row.totalWeight]))

	return selectedScopes.map(
		(scope) =>
			({
				scope,
				totalWeight: weightsByScope.get(scope) ?? 0n,
			}) satisfies BanScopeWeight,
	)
})
