import {DateTime, Effect} from 'effect'

import {checkCurrentBansAndExcessiveActivities} from '#/db/ops/_current-bans-and-excessive-activities.ts'
import {GENERIC_AUTH_FAILURE_MESSAGE, VERIFICATION_EXPIRED_MESSAGE} from '#/db/ops/auth/messages.ts'
import {verifyLiveSession} from '#/db/ops/auth/sessions/_verify-live-session.ts'
import {opsFailure} from '#/db/ops/ops-error.ts'
import {rateLimitFailure} from '#/db/ops/rate-limit-error.ts'

/**
 * The shared entry gate for a sudo-gated account mutation: the refresh session
 * must be live, the sudo lease unexpired, and no ban or limit refusal active.
 */
export const assertAccountChangeAllowed = Effect.fn('assertAccountChangeAllowed')(function* ({
	ipAddress,
	userId,
	refreshToken,
	sudoExpiresAt,
}: {
	ipAddress: string
	userId: string
	refreshToken: string
	sudoExpiresAt?: DateTime.Utc
}) {
	yield* verifyLiveSession({refreshToken, userId})

	if (!sudoExpiresAt || DateTime.isPastUnsafe(sudoExpiresAt))
		return yield* opsFailure({
			failureCause: 'STALE_VERIFICATION',
			userId,
			message: VERIFICATION_EXPIRED_MESSAGE,
		})

	const currentBansAndExcessiveActivities = yield* checkCurrentBansAndExcessiveActivities({
		ipAddress,
		userId,
	})

	if (currentBansAndExcessiveActivities.length)
		return yield* rateLimitFailure({message: GENERIC_AUTH_FAILURE_MESSAGE, userId})
})
