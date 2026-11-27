import {DateTime, Effect} from 'effect'

import type {Tx} from '#/db/helpers/types.ts'
import * as sessionsCascades from '#/db/models/sessions/cascades.ts'
import {SUDO_EXPIRATION_WINDOW} from '#/db/ops/auth/consts.ts'
import {generateAccessToken} from '#/db/ops/auth/tokens/_access-token.ts'
import type {NonceWithHash} from '#/db/ops/auth/tokens/_refresh-token.ts'

import {createSession} from './_create-session.ts'

/**
 * Archives every session for the user and creates a replacement for the current
 * device, including a fresh access token with a new sudo lease.
 *
 * Call inside the transaction that commits the credential or identity change,
 * after the new session generation is known. Generate the nonce and its hash
 * before the transaction opens: hashing runs on the AuthHasher Durable Object.
 * Wrap the caller's transaction with `retryTransientOrArchiveRace`: the archive
 * can lose a concurrent race.
 */
export const reissueSession = Effect.fn('reissueSession')(function* (
	{
		userId,
		expectedSessionGeneration,
		ipAddress,
		userAgent,
		country,
		city,
		region,
		...sessionNonce
	}: {
		userId: string
		expectedSessionGeneration: number
		ipAddress: string
		userAgent: string
		country: string
		city: string | null
		region: string | null
	} & NonceWithHash,
	tx: Tx,
) {
	yield* sessionsCascades
		.archiveByUser({userId}, {tx})
		.pipe(Effect.catchTag('ArchiveNotFoundError', () => Effect.void))

	const session = yield* createSession(
		{
			userId,
			expectedSessionGeneration,
			ipAddress,
			userAgent,
			country,
			city,
			region,
			...sessionNonce,
		},
		tx,
	)

	const sudoExpiresAt = DateTime.add(yield* DateTime.now, {
		milliseconds: SUDO_EXPIRATION_WINDOW,
	})

	const access = yield* generateAccessToken({userId, sessionId: session.id, sudoExpiresAt})

	return {session, access, sudoExpiresAt}
})
