import {Effect, Schema} from 'effect'

import type {Tx} from '#/db/helpers/types.ts'
import * as usersQueries from '#/db/models/users/queries.ts'

/**
 * The auth generation moved after the caller read it: a password change,
 * email change, email-change recovery, or sign-out-all committed while the
 * credential proof or the authority mint was in flight.
 */
export class AuthGenerationChangedError extends Schema.TaggedError<
	AuthGenerationChangedError,
	{readonly brand: unique symbol}
>()('AuthGenerationChangedError', {message: Schema.String}) {}

/**
 * Locks the user row and checks that the committed auth generation still
 * equals the value captured at op entry.
 *
 * Call this inside the authoritative transaction whose effect must not land
 * after a revocation or auth-state change. The row lock makes the check and
 * the effect atomic: the value cannot move between them. The caller maps the
 * failure to its own message and weight.
 */
export const assertAuthGeneration = Effect.fn('assertAuthGeneration')(function* ({
	userId,
	expectedAuthGeneration,
	tx,
}: {
	userId: string
	expectedAuthGeneration: number
	tx: Tx
}) {
	const [identity] = yield* usersQueries.selectAuthGenerationForUpdate({id: userId}, tx)

	if (!identity || identity.authGeneration !== expectedAuthGeneration)
		return yield* new AuthGenerationChangedError({
			message: 'User auth state changed during the operation',
		})
})
