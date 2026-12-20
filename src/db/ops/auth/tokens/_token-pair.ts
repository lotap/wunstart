import {Effect} from 'effect'

import type {OpsError} from '#/db/ops/ops-error.ts'
import {SESSION_EXPIRED_MESSAGE} from '#/isomorphic/auth-messages.ts'

import {hkdfFailure, jwtFailureVerdict} from './_jwt-utils.ts'
import {extractRefreshTokenPayload} from './_refresh-token.ts'
import {REFRESH_FAILURE_CAUSES} from './refresh-token-policies.ts'
import {type DeadSessionError, deadSessionFailure} from './token-error.ts'

/**
 * Require the access token and the refresh token to name the same session.
 *
 * Both tokens are already verified by their own signature/encryption; this is
 * the token-to-token binding, with no session-row read. A valid access token
 * carrying another session’s refresh token is a dead or mixed pair: callers
 * must clear both cookies rather than fall back to refresh.
 */
export const assertTokenPair = Effect.fn('assertTokenPair')(function* ({
	access,
	refreshToken,
}: {
	access: {userId: string; sessionId: string}
	refreshToken: string
}) {
	const refresh = yield* extractRefreshTokenPayload(refreshToken).pipe(
		Effect.catch((error): Effect.Effect<never, DeadSessionError | OpsError> => {
			const verdict = jwtFailureVerdict(error)

			/** An HKDF failure is infrastructure, not a token verdict */
			if (verdict === 'hkdf') return Effect.fail(hkdfFailure(error))

			/**
			 * The access token proves the caller; an unusable refresh JWS is a
			 * dead pair, not a failed credential. Charge no ban weight and let the
			 * boundary clear both cookies.
			 */
			return Effect.fail(
				deadSessionFailure({
					failureCause: REFRESH_FAILURE_CAUSES[verdict],
					userId: access.userId,
					meta: {operation: error.operation},
					rateAllowance: Infinity,
					message: SESSION_EXPIRED_MESSAGE,
				}),
			)
		}),
	)

	if (refresh.sessionId !== access.sessionId)
		return yield* deadSessionFailure({
			failureCause: 'TOKEN_PAIR_MISMATCH',
			userId: access.userId,
			meta: {
				accessSessionId: access.sessionId,
				refreshSessionId: refresh.sessionId,
			},
			rateAllowance: Infinity,
			message: SESSION_EXPIRED_MESSAGE,
		})

	return refresh
})
