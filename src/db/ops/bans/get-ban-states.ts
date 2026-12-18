import {Effect} from 'effect'

import * as activitiesBansQueries from '#/db/models/activities---bans/queries.ts'

import {buildBanQueryTargets, isProductBanScope} from './_build-ban-query-targets.ts'

/** Ban scopes a product action may enforce; auth and archive scopes stay internal. */
export type ProductBanScope = 'IP_ADDRESS' | 'ANON' | 'USER'

export type BanState = {
	scope: ProductBanScope
	source: 'active_bans' | 'excessive_activities'
	expiresAt: Date | null
	totalWeight: bigint
}

export type BanQueryInput = {
	scopes: readonly ProductBanScope[]
	ipAddress: string
	userId?: string | null
	anonId?: string | null
}

/**
 * Reads the current ban states for explicitly selected product-ban scopes.
 * Each scope is evaluated independently: active ban first, otherwise its
 * over-threshold activity candidate. No scope's weight is folded into another,
 * and this read does not stash a partial snapshot for activity logging:
 * logging queries fresh for every scope its own activity implicates.
 */
export const getBanStates = Effect.fn('getBanStates')(function* ({
	scopes,
	ipAddress,
	userId,
	anonId,
}: BanQueryInput) {
	const {scopes: selectedScopes, targets} = yield* buildBanQueryTargets({
		scopes,
		ipAddress,
		userId,
		anonId,
	})

	const rows =
		yield* activitiesBansQueries.selectCurrentBansAndExcessiveActivitiesByTargets(targets)

	const activeByScope = new Map<ProductBanScope, BanState>()
	const excessiveByScope = new Map<ProductBanScope, BanState>()

	for (const row of rows) {
		if (!isProductBanScope(row.scope)) continue

		const state = {
			scope: row.scope,
			source: row.source,
			expiresAt: row.expiresAt,
			totalWeight: row.totalWeight,
		} satisfies BanState

		if (row.source === 'active_bans') activeByScope.set(row.scope, state)
		else excessiveByScope.set(row.scope, state)
	}

	const states: BanState[] = []

	for (const scope of selectedScopes) {
		const state = activeByScope.get(scope) ?? excessiveByScope.get(scope)

		if (state) states.push(state)
	}

	return states
})
