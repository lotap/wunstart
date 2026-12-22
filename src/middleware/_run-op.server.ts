import {createServerOnlyFn} from '@tanstack/react-start'
import {Effect, Layer, Schema} from 'effect'

import {AuthAttemptAllowanceError} from '#/db/ops/auth-attempt-allowance-error.ts'
import {DeadSessionError} from '#/db/ops/auth/tokens/token-error.ts'
import type {OpsErrorContract} from '#/db/ops/ops-error.ts'
import {RateLimitError} from '#/db/ops/rate-limit-error.ts'
import {ServiceUnavailableError} from '#/db/ops/service-unavailable-error.ts'

import {clearAuthCookies} from './_set-auth-cookies.ts'
import {throwKnownServerError} from './known-server-error.ts'

/**
 * Ops have different Effect signatures (differing success/error/context types), so a single
 * wrapper type can't express them all. The generics below restore full inference at each
 * call site: op, args, and result are derived from the concrete op passed in.
 *
 * `L` is the caller-supplied tuple of layers (e.g. `[dbLayer, authLayer]`). It's constrained
 * to be non-empty, which is exactly what `Effect.provide` expects, so no cast is needed there.
 *
 * `T` is constrained to `Op<L>` so the call site fails to compile if `op` requires a service
 * the caller's layers don't provide.
 *
 * The op's params position is `never` rather than `any`. Any concrete op function is
 * assignable to `(params: never) => ...` by contravariance, and the success channel
 * is `unknown`, so the requirement union `Layer.Success<L[number]>` is the only part
 * of the constraint that still checks anything (besides the failure channel). That
 * is exactly the layers-supply check this needs.
 *
 * `OpFailure` covers every failure an op can produce: tagged ops errors conform to
 * the ops-error contract, while driver, schema, and config failures extend `Error`.
 */
type Layers = [Layer.Any, ...Array<Layer.Any>]

type OpFailure = Error | OpsErrorContract

type Op<L extends Layers> = (
	params: never,
) => Effect.Effect<unknown, OpFailure, Layer.Success<L[number]>>

/** Function-shaped constraint for `Parameters`/`ReturnType` extraction; every op satisfies it */
type OpFn = (params: never) => Effect.Effect<unknown, OpFailure, unknown>

type OpArgs<T extends OpFn> = Parameters<T>[0]

type OpResult<T extends OpFn> = Effect.Success<ReturnType<T>>

type RunArgs<L extends Layers, T extends Op<L>> = {
	op: T
	data: OpArgs<T>
	layers: L
}

/**
 * Convenience function to reduce boilerplate in middleware & server fns
 *
 * - unwraps Effect result into plain value
 * - answers a ban-refusal `RateLimitError` or `AuthAttemptAllowanceError`
 *   as a direct 429 carrying its message, and exhausted rollback-safe retry
 *   conflicts (`ServiceUnavailableError`) as a direct 503 with the shared safe
 *   message. The in-memory limiter remains for the request lanes, not op
 *   refusals
 * - any other failure rejects the promise (throws), so callers handle their own
 *   error classification, e.g. the auth middlewares decide the request's
 *   identity state inline (see `verify-auth.ts` / `verify-anon.ts`)
 * - wraps entire op in createServerOnlyFn to prevent client-side leakage
 *
 * @returns The op's success value; or rejects with the op's failure, or
 *          throws a 429 or 503 carrying the mapped failure's message
 */
export const runOp = createServerOnlyFn(
	async <T extends Op<L>, const L extends Layers>(args: RunArgs<L, T>): Promise<OpResult<T>> => {
		const {op, data, layers} = args

		const effect = Effect.provide(op(data), layers).pipe(
			Effect.tapError((cause) => {
				if (Schema.is(AuthAttemptAllowanceError)(cause) || Schema.is(RateLimitError)(cause)) {
					return Effect.sync(() => throwKnownServerError(429, cause.message))
				}

				if (Schema.is(ServiceUnavailableError)(cause)) {
					return Effect.sync(() => throwKnownServerError(503, cause.message))
				}

				return Effect.void
			}),
		)

		// SAFETY: `Op<L>` erases the concrete op's success type to `unknown`, and this cast
		// restores the exact success type `T` declares. The failure channel is left exactly
		// as `Effect.provide` and the tap above leave it.
		return Effect.runPromise(
			effect as Effect.Effect<OpResult<T>, Layer.Error<L[number]> | OpFailure>,
		)
	},
)

/**
 * `runOp` for handlers whose op already checked the refresh session with
 * `verifyLiveSession`. When that check throws `DeadSessionError`, drop the auth
 * cookies before rethrowing.
 *
 * The access token keeps working for up to 15 minutes after its Session is
 * gone. A failed live-session check is the point where the server knows the
 * cookie pair is dead, so it should not leave the browser carrying it.
 *
 * Not for `signOutAll`: that handler stays strict on purpose and keeps the
 * cookies when a dead or forged token fails the all-device sign-out.
 */
export const runOpClearingDeadSession = createServerOnlyFn(
	async <T extends Op<L>, const L extends Layers>(args: RunArgs<L, T>): Promise<OpResult<T>> => {
		try {
			return await runOp(args)
		} catch (error) {
			if (Schema.is(DeadSessionError)(error)) clearAuthCookies()

			throw error
		}
	},
)
