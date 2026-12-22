import type {env} from 'cloudflare:workers'
import {Context, Effect, Layer, Schema} from 'effect'

import {AUTH_INTERNAL_FAILURE_MESSAGE} from '#/db/ops/auth/messages.ts'

import {logFailureCause, opsFailure} from './ops-error.ts'

/**
 * Layer-build failure: the Workers runtime or the `AUTH_HASHER` binding is
 * unavailable. Mapped to a weight-0 internal ops failure so binding outages are
 * charged like hash failures, not as unknown baseline-weight errors.
 */
const bindingFailure = () =>
	opsFailure({
		failureCause: 'INTERNAL_ERROR',
		rateAllowance: Infinity,
		meta: {operation: 'binding'},
		message: AUTH_INTERNAL_FAILURE_MESSAGE,
	})

/** Intermediate binding error carrying the raw cause before weight-0 mapping. */
class BindingError extends Schema.TaggedError<BindingError, {readonly brand: unique symbol}>()(
	'BindingError',
	{cause: Schema.Defect()},
) {}

export class HashingStub extends Context.Service<
	HashingStub,
	ReturnType<NonNullable<typeof env.AUTH_HASHER>['get']>
>()('HashingStub') {
	/**
	 * Layer scoped to a single hasher instance so the Wasm kernel is loaded once per shard.
	 *
	 * The `cloudflare:workers` import must stay lazy. The module only exists inside the
	 * Workers runtime, so this module stays importable (and type-only) everywhere else.
	 *
	 * Authenticated call sites pass `userHasherKey(userId)`; pre-auth call sites wrap
	 * the hash with `withPreAuthHashing(ipAddress)` (`_pre-auth-hasher.ts`), which
	 * resolves the HMAC-keyed network key and provides its stub. The post-verification sign-up
	 * nonce keeps the raw Anon id. `strict-effect-provide` warns that a layer provided
	 * below an entry point can outlive the scope that uses it. This layer is created
	 * and released inside the op that needs it, so it cannot outlive that scope; call
	 * sites disable the warning locally.
	 */
	static layer(name: string) {
		return Layer.effect(
			HashingStub,
			Effect.gen(function* () {
				// The lazy import and the binding lookup each carry a typed error, so a missing
				// AUTH_HASHER surfaces as a weight-0 internal ops failure, not a defect
				const {env} = yield* Effect.tryPromise({
					try: () => import('cloudflare:workers'),
					catch: (cause) => new BindingError({cause}),
				}).pipe(
					Effect.tapError((error) =>
						logFailureCause('HashingStub runtime import failed', 'binding', error.cause),
					),
				)

				return yield* Effect.try({
					try: () => env.AUTH_HASHER.get(env.AUTH_HASHER.idFromName(name)),
					catch: (cause) => new BindingError({cause}),
				}).pipe(
					Effect.tapError((error) =>
						logFailureCause('HashingStub binding failed', 'binding', error.cause),
					),
				)
			}).pipe(Effect.mapError(() => bindingFailure())),
		)
	}
}
