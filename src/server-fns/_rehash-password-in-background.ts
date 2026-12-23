import {Effect} from 'effect'

import {dbLayer} from '#/db/index.ts'
import {userHasherKey} from '#/db/ops/auth/_hasher-key.ts'
import {rehashPassword} from '#/db/ops/auth/strategies/password/_rehash-password.ts'
import {extractErrorProps} from '#/db/ops/ops-error.ts'
import {HashingStub} from '#/db/ops/service-bindings.ts'

const warnScheduleFailure = (detail: string, cause: unknown) =>
	Effect.runPromise(
		Effect.logWarning(
			'Failed to schedule the password rehash after sign-in',
			detail,
			cause instanceof Error ? cause.message : String(cause),
		),
	)

/**
 * Best-effort rehash after sign-in. It runs in its own runtime because runOp
 * tears its layers down on return. On Workers, waitUntil keeps the Worker alive;
 * outside Workers there is no scheduler, so it logs a runtime failure instead of
 * starting detached work.
 */
export const rehashPasswordInBackground = async (params: {
	userId: string
	password: string
	passwordHash: string
}) => {
	let waitUntil: ((promise: Promise<unknown>) => void) | undefined

	try {
		;({waitUntil} = await import('cloudflare:workers'))
	} catch (cause) {
		/**
		 * No Workers scheduler: return a clear runtime failure instead of
		 * starting a detached rehash. Non-Workers hosts own their own hand-off.
		 */
		await warnScheduleFailure('background scheduling requires the Workers runtime', cause)

		return
	}

	const rehash = Effect.runPromise(
		rehashPassword(params).pipe(
			// oxlint-disable-next-line effecttsgo/strict-effect-provide
			Effect.provide([dbLayer, HashingStub.layer(userHasherKey(params.userId))]),
			Effect.catchCause((cause) =>
				Effect.logWarning('Failed to rehash the password after sign-in', {
					operation: 'rehashPassword',
					...extractErrorProps(cause),
				}),
			),
		),
	)

	try {
		waitUntil(rehash)
	} catch (cause) {
		/** No scheduler accepted the promise: await it so the rehash is not left floating. */
		await rehash
		await warnScheduleFailure('waitUntil rejected the background task', cause)
	}
}
