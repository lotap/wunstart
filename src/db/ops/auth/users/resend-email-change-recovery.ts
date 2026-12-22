import {Effect} from 'effect'

import {
	captureEvaluatedAt,
	claimAndCaptureEvaluatedAt,
	isLiveAt,
} from '#/db/helpers/evaluated-at-fns.ts'
import {lockScopes} from '#/db/helpers/lock-scopes-fns.ts'
import {DB} from '#/db/index.ts'
import {RECOVERY_CODE_LENGTH} from '#/db/models/email-change-recoveries/consts.ts'
import * as recoveriesQueries from '#/db/models/email-change-recoveries/queries.ts'
import {createOpsFn} from '#/db/ops/_create-ops-fn.ts'
import {checkCurrentBansAndExcessiveActivities} from '#/db/ops/_current-bans-and-excessive-activities.ts'
import {retryRollbackSafeDb} from '#/db/ops/_retry.ts'
import {authAttemptAllowanceFailure} from '#/db/ops/auth-attempt-allowance-error.ts'
import {enforceAuthAttemptAllowance} from '#/db/ops/auth/_attempt-allowance.ts'
import {hashTarget} from '#/db/ops/auth/_hashing.ts'
import {generateNumericCode} from '#/db/ops/auth/_numeric-code.ts'
import {withPreAuthHashing} from '#/db/ops/auth/_pre-auth-hasher.ts'
import {AUTH_ATTEMPT_ALLOWANCE_EXHAUSTED_MESSAGE} from '#/db/ops/auth/messages.ts'
import type {AnonTokenPayloadCustomClaims} from '#/db/ops/auth/tokens/_anon-token.ts'
import {formatBanCooldownMessage} from '#/db/ops/bans/ban-cooldown.ts'
import {rateLimitFailure} from '#/db/ops/rate-limit-error.ts'
import {EmailCredentials} from '#/isomorphic/validations/auth.ts'

import {emailAnchorScope} from './_email-anchor-scope.ts'
import {sendEmailChangeRecoveryCode} from './_email-change-notifications.ts'

/**
 * Sends a fresh recovery code to the anchor for one address.
 *
 * The response body and status are identical whether or not an anchor exists,
 * and a render or send failure is logged without changing the response. Only
 * an existing anchor awaits render and transport delivery, so response timing
 * can still distinguish an anchor from a miss; that narrow residual oracle is
 * accepted. The recovery window never extends; only the code clock restarts.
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
			message: formatBanCooldownMessage(currentBansAndExcessiveActivities),
			/** Denial payload omits failedCredential, so weight routes to IP scope; meta keeps the email for audit */
			meta: {credential: email},
			anonId: registeredAnonId,
		})

	const {allowed} = yield* enforceAuthAttemptAllowance({
		ipAddress,
		email,
		/** No trusted-source escape: recovery can legitimately start on a new network */
		user: undefined,
	})

	if (!allowed)
		return yield* authAttemptAllowanceFailure({
			message: AUTH_ATTEMPT_ALLOWANCE_EXHAUSTED_MESSAGE,
			/** Allowance-exhausted denials carry weight 0; meta keeps the email for audit only */
			meta: {credential: email},
			anonId: registeredAnonId,
		})

	const db = yield* DB
	const checkAt = yield* captureEvaluatedAt(db)
	const anchors = yield* recoveriesQueries.selectByAnchorEmail({anchorEmail: email})
	const activeAnchors = anchors.filter((anchor) => isLiveAt(anchor.windowExpiresAt, checkAt))
	const [anchor] = activeAnchors

	const recoveryCode = generateNumericCode(RECOVERY_CODE_LENGTH)

	const targetUserId = activeAnchors.length === 1 && anchor ? anchor.userId : undefined

	/**
	 * Hash even when no code will be sent, so the miss path still performs the
	 * same code-derivation work; delivery timing is the accepted residual noted
	 * above. The attempt allowance above already bounds this work.
	 */
	const codeHash = yield* hashTarget(recoveryCode).pipe(withPreAuthHashing(ipAddress))

	let rotatedAnchor: {anchorEmail: string; windowExpiresAt: Date} | null = null

	if (activeAnchors.length === 1 && anchor) {
		const [rotated] = yield* retryRollbackSafeDb(
			db.transaction((tx) =>
				Effect.gen(function* () {
					/**
					 * Lock the address and verified generation before deciding. A
					 * recovery transaction can hold this row lock through later waits
					 * and then roll back past expiry; the captured time follows both
					 * claims.
					 */
					const {
						claimed: [lockedAnchor],
						evaluatedAt,
					} = yield* claimAndCaptureEvaluatedAt(
						tx,
						Effect.gen(function* () {
							yield* lockScopes([emailAnchorScope(anchor.anchorEmail)], tx)

							return yield* recoveriesQueries.selectWithCodeForUpdate(
								{id: anchor.id, codeHash: anchor.codeHash},
								tx,
							)
						}),
					)

					if (!lockedAnchor) return []

					/**
					 * Recheck the whole address under the address lock with the captured
					 * evaluation time: another active anchor can appear after the entry
					 * read, and a window that closed while waiting is no longer active.
					 */
					const activeAnchorsForAddress = (yield* recoveriesQueries.selectByAnchorEmail(
						{anchorEmail: lockedAnchor.anchorEmail},
						tx,
					)).filter((candidate) => isLiveAt(candidate.windowExpiresAt, evaluatedAt))

					if (
						activeAnchorsForAddress.length !== 1 ||
						activeAnchorsForAddress[0]?.id !== lockedAnchor.id
					)
						return []

					return yield* recoveriesQueries.rotateCode(
						{
							id: lockedAnchor.id,
							codeHash: lockedAnchor.codeHash,
							nextCodeHash: codeHash,
							evaluatedAt,
						},
						tx,
					)
				}),
			),
		)

		/**
		 * A refused floor, expired window, concurrent resend, ambiguous address, or
		 * archived row sends nothing
		 */
		if (rotated)
			rotatedAnchor = {
				anchorEmail: rotated.anchorEmail,
				windowExpiresAt: rotated.windowExpiresAt,
			}
	}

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
			 * the database send floor are the bound; auth logging never charges
			 * USER scope.
			 */
			weight: 0,
			meta: {codeDelivery: rotatedAnchor ? 'rotated' : 'suppressed'},
		},
	}
})

export const resendEmailChangeRecovery = createOpsFn({
	fn: _resendEmailChangeRecovery,
	label: 'AUTH_USERS_RESEND_EMAIL_CHANGE_RECOVERY',
})
