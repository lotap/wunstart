import {Effect, type DateTime} from 'effect'

import {archive as archiveUser} from '#/db/models/users/cascades.ts'
import {createOpsFn} from '#/db/ops/_create-ops-fn.ts'
import {assertAccountChangeAllowed} from '#/db/ops/auth/_assert-account-change.ts'
import {generateAnonToken} from '#/db/ops/auth/tokens/_anon-token.ts'

/**
 * Remove the signed-in user's account.
 *
 * Requires fresh identity verification (sudo). A stale one must re-verify via
 * password-reverify/email-reverify first. The archival cascades archive the
 * user's sessions and email verifications and re-point activities/bans to the
 * users_archive row; the success activity this op logs afterwards resolves its
 * own userId to the users_archive id when the FK proves the row has moved
 */
const _removeUser = Effect.fn('removeUser')(function* ({
	ipAddress,
	userAgent,
	country,
	city,
	region,
	userId,
	sudoExpiresAt,
	refreshToken,
}: {
	ipAddress: string
	userAgent: string
	country: string
	city: string | null
	region: string | null
	userId: string
	sudoExpiresAt?: DateTime.Utc
	refreshToken: string
}) {
	yield* assertAccountChangeAllowed({ipAddress, userId, refreshToken, sudoExpiresAt})

	/**
	 * Archive the user. A concurrent removal (another device/tab) may have
	 * archived it already, but the desired end state (no active account) holds
	 * either way, so treat that as a no-op success
	 */
	yield* archiveUser({id: userId}).pipe(Effect.catchTag('ArchiveNotFoundError', () => Effect.void))

	/** Create a new anon token so the client leaves with a clean anonymous identity */
	const anonToken = yield* generateAnonToken({
		ipAddresses: [ipAddress],
		userAgents: [userAgent],
		countries: [country],
		cities: city ? [city] : [],
		regions: region ? [region] : [],
	})

	return {anonToken}
})

export const removeUser = createOpsFn({
	fn: _removeUser,
	label: 'AUTH_USERS_REMOVE_USER',
})
