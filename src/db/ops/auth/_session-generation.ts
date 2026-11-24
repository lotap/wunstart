import {Effect, Schema} from 'effect'

import type {Tx} from '#/db/helpers/types.ts'
import * as usersQueries from '#/db/models/users/queries.ts'

/**
 * The identity generation moved after the caller read it: a password change,
 * email change, or sign-out-all committed while the credential proof or the
 * authority mint was in flight.
 */
export class SessionGenerationChangedError extends Schema.TaggedError<
	SessionGenerationChangedError,
	{readonly brand: unique symbol}
>()('SessionGenerationChangedError', {message: Schema.String}) {}

/**
 * Locks the user row and checks that the committed generation still equals the
 * value captured at op entry.
 *
 * Call this inside the authoritative transaction whose effect must not land
 * after a revocation or identity change. The row lock makes the check and the
 * effect atomic: the generation cannot move between them. The caller maps the
 * failure to its own message and weight.
 */
export const assertSessionGeneration = Effect.fn('assertSessionGeneration')(function* ({
	userId,
	expectedSessionGeneration,
	tx,
}: {
	userId: string
	expectedSessionGeneration: number
	tx: Tx
}) {
	const [identity] = yield* usersQueries.selectSessionGenerationForUpdate({id: userId}, tx)

	if (!identity || identity.sessionGeneration !== expectedSessionGeneration)
		return yield* new SessionGenerationChangedError({
			message: 'User identity changed during the operation',
		})
})
