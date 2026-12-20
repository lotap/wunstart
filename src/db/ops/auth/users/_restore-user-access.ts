import {Effect} from 'effect'

import {checkCurrentBansAndExcessiveActivities} from '#/db/ops/_current-bans-and-excessive-activities.ts'
import {authAttemptAllowanceFailure} from '#/db/ops/auth-attempt-allowance-error.ts'
import {
	enforceAuthAttemptAllowance,
	enforceNetworkAuthAttemptAllowance,
} from '#/db/ops/auth/_attempt-allowance.ts'
import {AUTH_ATTEMPT_ALLOWANCE_EXHAUSTED_MESSAGE} from '#/db/ops/auth/messages.ts'
import {formatBanCooldownMessage} from '#/db/ops/bans/ban-cooldown.ts'
import {rateLimitFailure} from '#/db/ops/rate-limit-error.ts'

/**
 * The gate shared by the user restore and resend ops: pre-check bans for the
 * client IP, the Anon, and (when the grant resolved) its email, then charge the
 * fixed auth attempt allowance.
 *
 * A resolved grant charges the credential allowance; an unknown grant has no
 * email to key, so it charges only the network allowance. A restore never passes
 * a known-network user, so the credential escape never applies.
 */
export const checkRestoreUserAccess = Effect.fn('checkRestoreUserAccess')(function* ({
	ipAddress,
	anonId,
	grantEmail,
}: {
	ipAddress: string
	anonId?: string
	grantEmail?: string
}) {
	const currentBansAndExcessiveActivities = yield* checkCurrentBansAndExcessiveActivities({
		ipAddress,
		anonId,
		failedCredential: grantEmail,
	})

	if (currentBansAndExcessiveActivities.length)
		return yield* rateLimitFailure({
			message: formatBanCooldownMessage(currentBansAndExcessiveActivities),
			/** Denial payload omits failedCredential, so weight routes to the IP scope; meta keeps the email for audit */
			meta: grantEmail ? {credential: grantEmail} : undefined,
			anonId,
		})

	if (grantEmail === undefined) {
		const {allowed} = yield* enforceNetworkAuthAttemptAllowance({ipAddress})

		if (!allowed)
			return yield* authAttemptAllowanceFailure({
				message: AUTH_ATTEMPT_ALLOWANCE_EXHAUSTED_MESSAGE,
				meta: {scope: 'NETWORK'},
				anonId,
			})

		return
	}

	const {allowed} = yield* enforceAuthAttemptAllowance({
		ipAddress,
		email: grantEmail,
		/** No known-network escape: a removed User cannot prove a known session network */
		user: undefined,
	})

	if (!allowed)
		return yield* authAttemptAllowanceFailure({
			message: AUTH_ATTEMPT_ALLOWANCE_EXHAUSTED_MESSAGE,
			/** Allowance-exhausted denials carry weight 0; meta keeps the email for audit only */
			meta: {credential: grantEmail},
			anonId,
		})
})
