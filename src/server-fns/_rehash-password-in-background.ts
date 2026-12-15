import {Effect} from 'effect'

import {dbLayer} from '#/db/index.ts'
import {userHasherKey} from '#/db/ops/auth/_hasher-key.ts'
import {rehashPassword} from '#/db/ops/auth/strategies/password/_rehash-password.ts'
import {HashingStub} from '#/db/ops/service-bindings.ts'

/**
 * Best-effort rehash after sign-in. It runs in its own runtime because runOp
 * tears its layers down on return; waitUntil keeps the Worker alive.
 */
export const rehashPasswordInBackground = async (params: {
	userId: string
	password: string
	passwordHash: string
}) => {
	const rehash = rehashPassword(params).pipe(
		// oxlint-disable-next-line effecttsgo/strict-effect-provide
		Effect.provide([dbLayer, HashingStub.layer(userHasherKey(params.userId))]),
		Effect.catchCause(() => Effect.logWarning('Failed to rehash the password after sign-in')),
	)

	const promise = Effect.runPromise(rehash)

	try {
		const {waitUntil} = await import('cloudflare:workers')
		waitUntil(promise)
	} catch {
		await Effect.runPromise(
			Effect.logWarning('Failed to schedule the password rehash after sign-in'),
		)
	}
}
