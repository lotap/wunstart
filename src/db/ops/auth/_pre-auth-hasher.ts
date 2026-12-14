import {Effect} from 'effect'

import {HashingStub} from '#/db/ops/service-bindings.ts'

import {preAuthHasherKey} from './_hasher-key.ts'

/**
 * Wrap one pre-auth hash with the network-keyed HashingStub layer.
 *
 * Key resolution runs inside the effect so a malformed address or the
 * system-ops sentinel fails closed as a defect.
 */
export const withPreAuthHashing =
	(ipAddress: string) =>
	<A, E>(effect: Effect.Effect<A, E, HashingStub>) =>
		Effect.suspend(() =>
			// oxlint-disable-next-line effecttsgo/strict-effect-provide
			Effect.provide(effect, HashingStub.layer(preAuthHasherKey(ipAddress))),
		)
