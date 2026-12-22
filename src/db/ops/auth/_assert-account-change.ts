import {Effect, type DateTime} from 'effect'

import {checkCurrentBansAndExcessiveActivities} from '#/db/ops/_current-bans-and-excessive-activities.ts'
import {assertSudoLease} from '#/db/ops/auth/_assert-sudo-lease.ts'
import {verifyLiveSession} from '#/db/ops/auth/sessions/_verify-live-session.ts'
import {formatBanCooldownMessage} from '#/db/ops/bans/ban-cooldown.ts'
import {rateLimitFailure} from '#/db/ops/rate-limit-error.ts'

/**
 * The shared entry gate for a sudo-gated account mutation: the refresh session
 * must be live, the sudo lease unexpired, and no IP/abuse ban or limit refusal
 * active. USER bans are product-action restrictions and never gate account
 * changes.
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
	const session = yield* verifyLiveSession({refreshToken, userId})
	yield* assertSudoLease({userId, sudoExpiresAt})

	const currentBansAndExcessiveActivities = yield* checkCurrentBansAndExcessiveActivities({
		ipAddress,
	})

	if (currentBansAndExcessiveActivities.length)
		return yield* rateLimitFailure({
			message: formatBanCooldownMessage(currentBansAndExcessiveActivities),
			userId,
		})

	return session
})
