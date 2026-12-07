import {Effect} from 'effect'

import * as recoveriesCascades from '#/db/models/email-change-recoveries/cascades.ts'
import {DUMMY_ARGON2_HASH, verifyTarget} from '#/db/ops/auth/_hashing.ts'
import {HashingStub} from '#/db/ops/service-bindings.ts'

/**
 * Retires expired anchors for one address. Called on recovery and resend
 * access; a row that is already expired is unusable, so cleanup failure is
 * logged and never fails the request. The cascade owns its transaction, so the
 * mismatch catch is outside it.
 */
export const retireExpiredRecoveryAnchors = (anchorEmail: string) =>
	recoveriesCascades.archiveExpiredByAnchorEmail({anchorEmail}).pipe(
		Effect.ignore({
			log: true,
			message: 'Failed to retire expired email change recovery anchors',
		}),
	)

/**
 * Runs the same Argon2 work as a real recovery-code check when there is no
 * anchor or no code to check, so response timing does not reveal whether the
 * address is in a recovery window.
 */
export const verifyDummyRecoveryCode = (code: string, hasherId: string) =>
	verifyTarget(DUMMY_ARGON2_HASH, code).pipe(
		// oxlint-disable-next-line effecttsgo/strict-effect-provide
		Effect.provide(HashingStub.layer(hasherId)),
	)
