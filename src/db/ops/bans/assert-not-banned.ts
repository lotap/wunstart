import {Effect} from 'effect'

import {rateLimitFailure} from '#/db/ops/rate-limit-error.ts'

import {formatBanCooldownMessage} from './ban-cooldown.ts'
import {type BanQueryInput, getBanStates} from './get-ban-states.ts'

/**
 * Asserts the explicitly selected product-ban scopes are not restricted
 * (active ban or over-threshold activity candidate). Returns the current scope
 * states on success, and fails with the framework's standard `RateLimitError`
 * carrying the predicted wait message when any selected scope is restricted.
 *
 * The caller owns product meaning and enforcement: choose only the scopes the
 * action checks, and set `countTowardUserBan: true` on the enclosing op only
 * when that activity should feed `USER`.
 */
export const assertNotBanned = Effect.fn('assertNotBanned')(function* ({
	scopes,
	ipAddress,
	userId,
	anonId,
}: BanQueryInput) {
	const states = yield* getBanStates({scopes, ipAddress, userId, anonId})

	if (states.length === 0) return states

	const refusedScopes = new Set(states.map((state) => state.scope))

	return yield* rateLimitFailure({
		message: formatBanCooldownMessage(states),
		userId: refusedScopes.has('USER') && userId ? userId : undefined,
		anonId: refusedScopes.has('ANON') && anonId ? anonId : undefined,
	})
})
