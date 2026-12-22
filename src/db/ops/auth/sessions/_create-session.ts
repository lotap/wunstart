import {DateTime, Effect} from 'effect'

import {claimAndCaptureEvaluatedAt} from '#/db/helpers/evaluated-at-fns.ts'
import type {Tx} from '#/db/helpers/types.ts'
import * as sessionsQueries from '#/db/models/sessions/queries.ts'
import {assertAuthGeneration} from '#/db/ops/auth/_auth-generation.ts'
import type {NonceWithHash} from '#/db/ops/auth/tokens/_refresh-token.ts'
import {generateRefreshToken} from '#/db/ops/auth/tokens/_refresh-token.ts'

/**
 * Inserts a session row from a precomputed {@link NonceWithHash} and signs its refresh token.
 *
 * The nonce must be generated via `generateNonce` BEFORE opening the transaction.
 * Its hash runs on the AuthHasher Durable Object (~hundreds of ms), and holding a
 * database transaction open across that call both stalls the connection pool and
 * forces the hashing work to repeat on every transient-DB retry.
 *
 * Session creation locks the user row and re-checks `expectedAuthGeneration`
 * against the committed value. That closes the race where a sign-in verifies a
 * credential, a revocation commits, and the session insert lands afterwards: the
 * insert either commits before the revocation (and the revocation archives it) or
 * waits for the revocation’s row lock and fails here.
 */
export const createSession = Effect.fn('createSession')(function* (
	{
		userId,
		ipAddress,
		userAgent,
		country,
		city,
		region,
		nonce,
		nonceHash,
		expectedAuthGeneration,
	}: {
		userId: string
		ipAddress: string
		userAgent: string
		country: string
		city: string | null
		region: string | null
		expectedAuthGeneration: number
	} & NonceWithHash,
	tx: Tx,
) {
	const {evaluatedAt} = yield* claimAndCaptureEvaluatedAt(
		tx,
		assertAuthGeneration({userId, expectedAuthGeneration, tx}),
	)

	const [session] = yield* sessionsQueries.insert(
		{
			userId,
			ipAddress,
			userAgent,
			country,
			cities: city ? [city] : [],
			regions: region ? [region] : [],
			nonceHash,
			evaluatedAt,
		},
		tx,
	)

	// should be unreachable, drizzle throws on failed insert but it makes the linter happy
	if (!session) return yield* Effect.die(new Error('Problem inserting session'))

	/** convert returned Date to DateTimeUtc */
	const expiresAt = DateTime.fromDateUnsafe(session.expiresAt)

	const refreshToken = yield* generateRefreshToken({
		exp: expiresAt,
		sessionId: session.id,
		generation: session.refreshGeneration,
		nonce,
	})

	return {...session, expiresAt, refreshToken}
})
