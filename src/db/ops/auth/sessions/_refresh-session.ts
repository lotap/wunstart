import {Effect} from 'effect'

import {captureEvaluatedAt} from '#/db/helpers/evaluated-at-fns.ts'
import {DB} from '#/db/index.ts'
import * as sessionsQueries from '#/db/models/sessions/queries.ts'
import type {activeTable} from '#/db/models/sessions/schemas.ts'
import {
	hkdfFailure,
	jwtFailureVerdict,
	type JwtHandlerError,
} from '#/db/ops/auth/tokens/_jwt-utils.ts'
import {extractRefreshTokenPayload} from '#/db/ops/auth/tokens/_refresh-token.ts'
import type {RefreshSessionInvalidReason} from '#/db/ops/auth/tokens/refresh-token-policies.ts'

type SessionRow = (typeof activeTable)['$inferSelect']

/**
 * What a refresh token resolves to: a live session, or why it cannot be used.
 * Callers supply their own error class, weight, and message for the failures.
 */
export type RefreshSessionResolution =
	| {
			readonly status: 'ok'
			readonly generation: number
			readonly nonce: string
			readonly session: SessionRow
	  }
	| {
			readonly status: 'invalid'
			readonly operation: JwtHandlerError['operation']
			readonly reason: RefreshSessionInvalidReason
	  }
	| {readonly status: 'missing'; readonly sessionId: string}

/**
 * Read the refresh token and load the session it names.
 *
 * The access token names the session, and `verifyAuth` requires it to match the
 * refresh JWS, but neither reads the session row. The access token is verified
 * without a database lookup, so it keeps working for up to 15 minutes after the
 * session was ended on another device (sign out all, password change). Without
 * this check such a device could still change the password or keep ending the
 * account’s new sessions, so any operation that must not act on a dead session
 * calls this first.
 *
 * Returns `invalid` when the token cannot be verified, `missing` when the row is
 * gone, expired, revoked, or past its absolute cap, and `ok` with the session otherwise. `reason` on an
 * invalid resolution separates a genuine token past its `exp` claim, a token
 * whose key id (`kid` header) is no longer in the secret map (treated as a
 * rotation state), and one with a known key id that never verified, so callers can weight the
 * deployment and end-of-session states separately from a failed credential
 * presentation. It does not compare the nonce (pair it with
 * `verifyRefreshNonce` when possession of the current token matters) and it
 * changes nothing. Callers choose the error class, weight, and message for each
 * failure, since the same dead session is routine for a sign-out and suspicious
 * elsewhere.
 */
export const decodeRefreshSession = Effect.fn('decodeRefreshSession')(function* ({
	token,
}: {
	token: string
}) {
	const decoded = yield* extractRefreshTokenPayload(token).pipe(
		Effect.map((payload) => ({ok: true, payload}) as const),
		Effect.catchTag('JwtHandlerError', (error) => {
			const verdict = jwtFailureVerdict(error)

			if (verdict === 'hkdf') return Effect.fail(hkdfFailure(error))

			return Effect.succeed({
				ok: false,
				operation: error.operation,
				reason: verdict,
			} as const)
		}),
	)

	if (!decoded.ok)
		return {
			status: 'invalid',
			operation: decoded.operation,
			reason: decoded.reason,
		} as const

	const {generation, nonce, sessionId} = decoded.payload
	const db = yield* DB
	const evaluatedAt = yield* captureEvaluatedAt(db)

	const [session] = yield* sessionsQueries.selectFromUnexpiredUnrevoked({
		id: sessionId,
		evaluatedAt,
	})

	if (!session) return {status: 'missing', sessionId} as const

	return {status: 'ok', generation, nonce, session} as const
})
