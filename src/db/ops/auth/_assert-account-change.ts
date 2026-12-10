import {Effect, type DateTime} from 'effect'

import {checkCurrentBansAndExcessiveActivities} from '#/db/ops/_current-bans-and-excessive-activities.ts'
import {assertSudoLease} from '#/db/ops/auth/_assert-sudo-lease.ts'
import {formatBanRetryWait} from '#/db/ops/auth/_ban-retry-wait.ts'
import {verifyLiveSession} from '#/db/ops/auth/sessions/_verify-live-session.ts'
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
	yield* assertSudoLease({userId, sudoExpiresAt})

	const currentBansAndExcessiveActivities = yield* checkCurrentBansAndExcessiveActivities({
		ipAddress,
		userId,
	})

	if (currentBansAndExcessiveActivities.length)
		return yield* rateLimitFailure({
			message: formatBanRetryWait(currentBansAndExcessiveActivities),
			userId,
		})
})
