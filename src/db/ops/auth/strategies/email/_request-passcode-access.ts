import {Effect} from 'effect'

import {ipNetwork} from '#/db/helpers/ip-network.ts'
import * as trustedSourcesUsersQueries from '#/db/models/trusted-sources---users/queries.ts'
import {checkCurrentBansAndExcessiveActivities} from '#/db/ops/_current-bans-and-excessive-activities.ts'
import {skipsCredentialAttempt} from '#/db/ops/auth/_attempt-allowance.ts'
import {formatBanCooldownMessage} from '#/db/ops/bans/ban-cooldown.ts'
import {rateLimitFailure} from '#/db/ops/rate-limit-error.ts'

/**
 * Refuses a passcode request when the client IP, Anon, or claimed credential
 * is banned, using the same trusted-source escape as password sign-in. Shared
 * by `emailRequestPasscode` and the pre-registration check, so an unregistered
 * request is refused before it inserts an Anon row.
 */
export const assertEmailRequestPasscodeAllowed = Effect.fn('assertEmailRequestPasscodeAllowed')(
	function* ({
		email,
		ipAddress,
		anonId,
		userId,
	}: {
		email?: string
		ipAddress: string
		anonId?: string
		userId?: string
	}) {
		/** Rate-limit check against IP, Anon, and credential churn; USER bans never gate auth sends. */
		const currentBansAndExcessiveActivities = yield* checkCurrentBansAndExcessiveActivities({
			ipAddress,
			anonId,
			failedCredential: email,
		})

		const credentialBanActive = currentBansAndExcessiveActivities.some(
			(element) => element.scope === 'FAILED_CREDENTIAL',
		)

		const otherBanActive = currentBansAndExcessiveActivities.some(
			(element) => element.scope !== 'FAILED_CREDENTIAL',
		)

		/**
		 * An unauthenticated request for an existing account gets the same
		 * trusted-source escape as password sign-in and passcode verification for the
		 * credential ban; IP/Anon bans, resend floor, send weight, and request lanes
		 * still apply. Authenticated requests, unknown emails, and new sign-up accounts
		 * keep the strict check.
		 *
		 * Accepted residual: this lookup is an advisory pre-check, not a guarantee.
		 * The trusted source can expire or be archived after it resolves and before
		 * the code is hashed/rendered, the verification row is inserted, or the email
		 * is sent, so an in-flight request may still send one code. That is accepted
		 * because passcode verification re-checks the credential ban and trusted
		 * source before authenticating (the email never grants sign-in by itself), and
		 * the send path stays bounded by IP/Anon bans, the resend floor, send weight,
		 * and request lanes. A database check cannot be atomic with the external email
		 * send; a late recheck would only narrow the window.
		 */
		let knownNetworkUser: {hasTrustedSource: boolean} | undefined

		if (!userId && credentialBanActive && email) {
			const [user] = yield* trustedSourcesUsersQueries.selectUserWithTrustedSourceByEmail({
				email,
				network: ipNetwork(ipAddress),
			})

			knownNetworkUser = user
		}

		if (
			otherBanActive ||
			(credentialBanActive && !skipsCredentialAttempt({user: knownNetworkUser, ipAddress}))
		)
			return yield* rateLimitFailure({
				message: formatBanCooldownMessage(currentBansAndExcessiveActivities),
				/** Denial payload omits failedCredential, so weight routes to IP scope; meta keeps the email for audit */
				meta: {credential: email},
				anonId,
				userId,
			})
	},
)
