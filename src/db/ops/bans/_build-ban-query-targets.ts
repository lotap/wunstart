import {Effect} from 'effect'

import {ipNetwork} from '#/db/helpers/ip-network.ts'

import type {BanQueryInput, ProductBanScope} from './get-ban-states.ts'

type BanQueryTargets = {
	ipNetwork: string | null
	failedCredential: null
	userId: string | null
	anonId: string | null
	usersArchiveId: null
	anonsArchiveId: null
}

export const isProductBanScope = (value: string): value is ProductBanScope =>
	value === 'IP_ADDRESS' || value === 'ANON' || value === 'USER'

/**
 * Validates the explicitly selected product-ban scopes and returns them in
 * caller order plus the target-column values expected by the ban queries.
 */
export const buildBanQueryTargets = Effect.fn('buildBanQueryTargets')(function* ({
	scopes,
	ipAddress,
	userId,
	anonId,
}: BanQueryInput) {
	const selectedScopes = new Set<ProductBanScope>()

	for (const scope of scopes) {
		if (!isProductBanScope(scope))
			return yield* Effect.die(
				new Error(`buildBanQueryTargets: unsupported scope ${String(scope)}`),
			)

		selectedScopes.add(scope)
	}

	if (selectedScopes.size === 0)
		return yield* Effect.die(new Error('buildBanQueryTargets: at least one scope is required'))

	if (selectedScopes.has('USER') && !userId)
		return yield* Effect.die(new Error('buildBanQueryTargets: USER scope requires userId'))

	if (selectedScopes.has('ANON') && !anonId)
		return yield* Effect.die(new Error('buildBanQueryTargets: ANON scope requires anonId'))

	return {
		scopes: [...selectedScopes],
		targets: {
			ipNetwork: selectedScopes.has('IP_ADDRESS') ? ipNetwork(ipAddress) : null,
			failedCredential: null,
			userId: selectedScopes.has('USER') ? (userId ?? null) : null,
			anonId: selectedScopes.has('ANON') ? (anonId ?? null) : null,
			usersArchiveId: null,
			anonsArchiveId: null,
		} satisfies BanQueryTargets,
	}
})
