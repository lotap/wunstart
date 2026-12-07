import {DateTime, Effect} from 'effect'

import {VERIFICATION_EXPIRED_MESSAGE} from '#/db/ops/auth/messages.ts'
import {opsFailure} from '#/db/ops/ops-error.ts'

/**
 * True when the sudo lease is missing or has lapsed.
 *
 * Exported for a layer that owns its own failure response: the email-change
 * passcode request throws at the server-fn boundary instead of building an op
 * failure. Everything else calls `assertSudoLease` or the write gate.
 */
export const isSudoLeaseExpired = (sudoExpiresAt: DateTime.Utc | undefined): boolean =>
	!sudoExpiresAt || DateTime.isPastUnsafe(sudoExpiresAt)

/**
 * Rejects an action whose sudo lease is missing or lapsed. The lease lives in
 * the access token, so this is the server-side check that it is still fresh.
 *
 * Writes call `assertAccountChangeAllowed`, which composes this with the
 * live-session and ban checks. A read that serves privileged data calls this
 * alone: it cannot mutate, so it does not need those two checks.
 */
export const assertSudoLease = Effect.fn('assertSudoLease')(function* ({
	userId,
	sudoExpiresAt,
}: {
	userId: string
	sudoExpiresAt?: DateTime.Utc
}) {
	if (isSudoLeaseExpired(sudoExpiresAt))
		return yield* opsFailure({
			failureCause: 'STALE_VERIFICATION',
			userId,
			message: VERIFICATION_EXPIRED_MESSAGE,
		})
})
