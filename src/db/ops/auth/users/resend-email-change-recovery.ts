import {Effect} from 'effect'

import * as recoveriesQueries from '#/db/models/email-change-recoveries/queries.ts'
import {createOpsFn} from '#/db/ops/_create-ops-fn.ts'
import {checkCurrentBansAndExcessiveActivities} from '#/db/ops/_current-bans-and-excessive-activities.ts'
import {authAttemptAllowanceFailure} from '#/db/ops/auth-attempt-allowance-error.ts'
import {enforceAuthAttemptAllowance} from '#/db/ops/auth/_attempt-allowance.ts'
import {formatBanRetryWait} from '#/db/ops/auth/_ban-retry-wait.ts'
import {hashTarget} from '#/db/ops/auth/_hashing.ts'
import {generateNumericCode} from '#/db/ops/auth/_numeric-code.ts'
import {AUTH_ATTEMPT_ALLOWANCE_EXHAUSTED_MESSAGE} from '#/db/ops/auth/messages.ts'
import type {AnonTokenPayloadCustomClaims} from '#/db/ops/auth/tokens/_anon-token.ts'
import {rateLimitFailure} from '#/db/ops/rate-limit-error.ts'
import {HashingStub} from '#/db/ops/service-bindings.ts'
import {EmailCredentials} from '#/isomorphic/validations/auth.ts'

import {sendEmailChangeRecoveryCode} from './_email-change-notifications.ts'
import {retireExpiredRecoveryAnchors} from './_email-change-recovery.ts'

/**
 * Sends a fresh 8-digit code to the anchor for one address.
 *
 * The response is identical whether or not an anchor exists: only the inbox
 * owner learns anything from delivery, and a render or send failure is logged
 * without changing the response. The 15-day window never extends; only the
 * code clock restarts.
 */
const _resendEmailChangeRecovery = Effect.fn('resendEmailChangeRecovery')(function* ({
	input: {email},
	ipAddress,
	timezone,
	anonTokenPayload,
}: {
	input: (typeof EmailCredentials)['Type']
	ipAddress: string
	timezone: string | null
	anonTokenPayload: AnonTokenPayloadCustomClaims
}) {
	const registeredAnonId = anonTokenPayload.registered ? anonTokenPayload.id : undefined

	const currentBansAndExcessiveActivities = yield* checkCurrentBansAndExcessiveActivities({
		ipAddress,
		anonId: registeredAnonId,
		failedCredential: email,
	})

	if (currentBansAndExcessiveActivities.length)
		return yield* rateLimitFailure({
			message: formatBanRetryWait(currentBansAndExcessiveActivities),
			/** Denial payload omits failedCredential, so weight routes to IP scope; meta keeps the email for audit */
			meta: {credential: email},
			anonId: registeredAnonId,
		})

	const {allowed} = yield* enforceAuthAttemptAllowance({
		ipAddress,
		email,
		/** No known-network escape: recovery can legitimately start on a new network */
		user: undefined,
	})

	if (!allowed)
		return yield* authAttemptAllowanceFailure({
			message: AUTH_ATTEMPT_ALLOWANCE_EXHAUSTED_MESSAGE,
			/** Allowance-exhausted denials carry weight 0; meta keeps the email for audit only */
			meta: {credential: email},
			anonId: registeredAnonId,
		})

	const anchors = yield* recoveriesQueries.selectByAnchorEmail({anchorEmail: email})
	const activeAnchors = anchors.filter((anchor) => anchor.isWindowActive)
	const hasExpiredAnchors = anchors.length !== activeAnchors.length
	const [anchor] = activeAnchors

	const recoveryCode = generateNumericCode(8)

	const targetUserId = activeAnchors.length === 1 && anchor ? anchor.userId : undefined

	const hasherId = targetUserId ?? anonTokenPayload.id

	return yield* Effect.gen(function* () {
		/**
		 * Hash even when no code will be sent, so a guessed address cannot be
		 * distinguished from an anchor by response timing. The attempt allowance
		 * above already bounds this work.
		 */
		const codeHash = yield* hashTarget(recoveryCode)

		let rotatedAnchor: {anchorEmail: string; windowExpiresAt: Date} | null = null

		if (activeAnchors.length === 1 && anchor) {
			const [rotated] = yield* recoveriesQueries.rotateCode({
				id: anchor.id,
				codeHash: anchor.codeHash,
				nextCodeHash: codeHash,
			})

			/** A refused floor, a concurrent resend, or an archived row sends nothing */
			if (rotated)
				rotatedAnchor = {
					anchorEmail: rotated.anchorEmail,
					windowExpiresAt: rotated.windowExpiresAt,
				}
		}

		if (hasExpiredAnchors) yield* retireExpiredRecoveryAnchors(email)

		if (rotatedAnchor)
			yield* sendEmailChangeRecoveryCode({
				to: rotatedAnchor.anchorEmail,
				code: recoveryCode,
				windowExpiresAt: rotatedAnchor.windowExpiresAt,
				timezone,
			}).pipe(
				Effect.ignore({
					log: true,
					message: 'Failed to dispatch the email change recovery code',
				}),
			)

		return {
			ok: true as const,
			logging: {
				anonId: registeredAnonId,
				userId: targetUserId,
				/**
				 * Weight 0: this is an unauthenticated send that an attacker can
				 * trigger for a guessed anchor address. The auth attempt allowance and
				 * the database send floor are the bound; charging the User scope would
				 * let a stranger ban the account.
				 */
				weight: 0,
				meta: {codeDelivery: rotatedAnchor ? 'rotated' : 'suppressed'},
			},
		}
	}).pipe(
		// oxlint-disable-next-line effecttsgo/strict-effect-provide
		Effect.provide(HashingStub.layer(hasherId)),
	)
})

export const resendEmailChangeRecovery = createOpsFn({
	fn: _resendEmailChangeRecovery,
	label: 'AUTH_USERS_RESEND_EMAIL_CHANGE_RECOVERY',
})
