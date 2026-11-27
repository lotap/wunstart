import {Effect} from 'effect'

import {createOpsFn} from '#/db/ops/_create-ops-fn.ts'

import {extractAccessTokenPayload} from './_access-token.ts'
import {hkdfFailure, jwtFailureVerdict} from './_jwt-utils.ts'
import {ACCESS_TOKEN_FAILURE_MESSAGE} from './_messages.ts'
import {assertTokenPair} from './_token-pair.ts'
import {ACCESS_TOKEN_FAILURES} from './access-token-policies.ts'
import {authTokenFailure} from './token-error.ts'

const _verifyAccess = Effect.fn('verifyAccess')(function* ({
	token,
	refreshToken,
}: {
	token: string
	refreshToken: string
}) {
	const payload = yield* extractAccessTokenPayload(token).pipe(
		Effect.mapError((error) => {
			const verdict = jwtFailureVerdict(error)

			if (verdict === 'hkdf') return hkdfFailure(error)

			return authTokenFailure({
				...ACCESS_TOKEN_FAILURES[verdict],
				meta: {operation: error.operation},
				message: ACCESS_TOKEN_FAILURE_MESSAGE,
			})
		}),
	)

	/** The access token must name the same session as the refresh JWS */
	yield* assertTokenPair({access: payload, refreshToken})

	/** Return the relevant data directly from the payload */
	const {exp: _exp, ...filteredPayload} = payload

	return filteredPayload
})

/**
 * Verify an access token, bind it to the refresh session, and return data from its payload.
 * Logging success is disabled by default to avoid using any database connections
 */
export const verifyAccess = createOpsFn({
	fn: _verifyAccess,
	label: 'AUTH_TOKENS_VERIFY_ACCESS',
	logOnSuccess: false,
})
