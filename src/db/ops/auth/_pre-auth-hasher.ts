import {Effect, Redacted} from 'effect'

import {HashingStub} from '#/db/ops/service-bindings.ts'

import {HasherShardSecretConfig} from './_auth-layer.ts'
import {preAuthHasherKey} from './_hasher-key.ts'

/**
 * Wrap one pre-auth hash with the HMAC-keyed HashingStub layer.
 *
 * Key resolution runs inside the effect so a malformed address, the
 * system-ops sentinel, or a missing secret fails closed as a defect.
 */
export const withPreAuthHashing =
	(ipAddress: string) =>
	<A, E>(effect: Effect.Effect<A, E, HashingStub>) =>
		Effect.gen(function* () {
			const secret = yield* HasherShardSecretConfig

			return yield* Effect.suspend(() =>
				// oxlint-disable-next-line effecttsgo/strict-effect-provide
				Effect.provide(
					effect,
					HashingStub.layer(preAuthHasherKey(ipAddress, Redacted.value(secret))),
				),
			)
		})
