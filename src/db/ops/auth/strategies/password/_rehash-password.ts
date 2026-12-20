import {Effect} from 'effect'

import * as usersQueries from '#/db/models/users/queries.ts'
import {retryTransientDb} from '#/db/ops/_retry.ts'
import {hashTarget} from '#/db/ops/auth/_hashing.ts'

/**
 * Rehash a password that was just verified when its stored hash lags
 * `HASHING_CONFIG`.
 *
 * The update is a compare-and-swap on the hash that was just verified: if a
 * concurrent password change committed a newer hash in the meantime, the update
 * matches zero rows and the newer password stays authoritative.
 */
export const rehashPassword = Effect.fn('rehashPassword')(function* ({
	userId,
	password,
	passwordHash,
}: {
	userId: string
	password: string
	passwordHash: string
}) {
	const newHash = yield* hashTarget(password)

	yield* retryTransientDb(
		usersQueries.updatePasswordHashIfMatches({id: userId, passwordHash, newHash}),
	)
})
