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
 * action checks. `countTowardUserBan` must match the enclosing op's
 * `countTowardUserBan` invocation option (pass `false` when it is omitted):
 * logging uses that option to decide whether this refusal extends or creates a
 * `USER` ban, and the predicted cooldown follows the same choice.
 */
export const assertNotBanned = Effect.fn('assertNotBanned')(function* ({
	scopes,
	ipAddress,
	userId,
	anonId,
	countTowardUserBan,
}: BanQueryInput & {
	/**
	 * The enclosing op's `countTowardUserBan` opt-in. Required so the predicted
	 * cooldown matches whether logging will extend or create a USER ban.
	 */
	countTowardUserBan: boolean
}) {
	const states = yield* getBanStates({scopes, ipAddress, userId, anonId})

	if (states.length === 0) return states

	const refusedScopes = new Set(states.map((state) => state.scope))

	return yield* rateLimitFailure({
		message: formatBanCooldownMessage(states, {countTowardUserBan}),
		userId: refusedScopes.has('USER') && userId ? userId : undefined,
		anonId: refusedScopes.has('ANON') && anonId ? anonId : undefined,
	})
})
