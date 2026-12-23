import {DateTime, Effect} from 'effect'

import {DB} from '#/db/index.ts'
import * as usersQueries from '#/db/models/users/queries.ts'
import {createOpsFn} from '#/db/ops/_create-ops-fn.ts'
import {checkCurrentBansAndExcessiveActivities} from '#/db/ops/_current-bans-and-excessive-activities.ts'
import {retryTransientOrArchiveRace} from '#/db/ops/_retry.ts'
import {authAttemptAllowanceFailure} from '#/db/ops/auth-attempt-allowance-error.ts'
import {enforceAccountAuthAttemptAllowance} from '#/db/ops/auth/_attempt-allowance.ts'
import {assertAuthGeneration} from '#/db/ops/auth/_auth-generation.ts'
import {userHasherKey} from '#/db/ops/auth/_hasher-key.ts'
import {verifyTarget} from '#/db/ops/auth/_hashing.ts'
import {recordTrustedSource} from '#/db/ops/auth/_trusted-sources.ts'
import {SUDO_EXPIRATION_WINDOW} from '#/db/ops/auth/consts.ts'
import {AUTH_ATTEMPT_ALLOWANCE_EXHAUSTED_MESSAGE} from '#/db/ops/auth/messages.ts'
import {
	assertLiveSessionForUpdate,
	verifyLiveSession,
} from '#/db/ops/auth/sessions/_verify-live-session.ts'
import {generateAccessToken} from '#/db/ops/auth/tokens/_access-token.ts'
import {formatBanCooldownMessage} from '#/db/ops/bans/ban-cooldown.ts'
import {extractErrorProps, opsFailure} from '#/db/ops/ops-error.ts'
import {rateLimitFailure} from '#/db/ops/rate-limit-error.ts'
import {HashingStub} from '#/db/ops/service-bindings.ts'
import {PasswordCredentials} from '#/isomorphic/validations/auth.ts'

import {needsRehash} from './_check-rehash.ts'
import {PASSWORD_REVERIFY_GENERIC_FAILURE_MESSAGE} from './_messages.ts'
import {rehashPassword} from './_rehash-password.ts'

/**
 * Verify a signed-in user's password.
 * If it's valid create a fresh access token with a new sudoExpiresAt date
 */
const _passwordReverify = Effect.fn('passwordReverify')(function* ({
	input: {password},
	ipAddress,
	userId,
	refreshToken,
}: {
	input: (typeof PasswordCredentials)['Type']
	ipAddress: string
	userId: string
	refreshToken: string
}) {
	/**
	 * Capture the generation before checking that the session is live. A sign-out
	 * before the check fails it; a sign-out after fails the locked session
	 * revalidation in the transaction (sign-out-all also changes the generation).
	 * Reading later would let a just-revoked session look valid.
	 */
	const [user] = yield* usersQueries.select({id: userId})

	/**
	 * Minting an access token is an identity-extending action: it must come from
	 * a live refresh session, not just a still-valid access token. Without this,
	 * a device evicted by `signOutAll` could renew its access token indefinitely
	 * with the password and never create a session row to revoke.
	 */
	/** The live refresh session is the only session this device may extend */
	const session = yield* verifyLiveSession({refreshToken, userId})

	/** Before processing, check the request network/abuse bans; USER bans never gate reverify. */
	const currentBansAndExcessiveActivities = yield* checkCurrentBansAndExcessiveActivities({
		ipAddress,
	})

	if (currentBansAndExcessiveActivities.length)
		return yield* rateLimitFailure({
			message: formatBanCooldownMessage(currentBansAndExcessiveActivities),
			userId,
		})

	if (!user)
		return yield* opsFailure({
			failureCause: 'USER_NOT_FOUND',
			/** meta, not the userId column: the referenced user may no longer exist, which would violate the FK */
			meta: {userId},
			rateAllowance: 4,
			message: PASSWORD_REVERIFY_GENERIC_FAILURE_MESSAGE,
		})

	const {passwordHash, authGeneration} = user

	if (!passwordHash)
		return yield* opsFailure({
			failureCause: 'NO_PASSWORD_ON_USER',
			userId,
			rateAllowance: 4,
			message: PASSWORD_REVERIFY_GENERIC_FAILURE_MESSAGE,
		})

	/** Bound account credential presentations before hashing; USER weight is never charged. */
	const accountAttempt = yield* enforceAccountAuthAttemptAllowance({userId})

	if (!accountAttempt.allowed)
		return yield* authAttemptAllowanceFailure({
			message: AUTH_ATTEMPT_ALLOWANCE_EXHAUSTED_MESSAGE,
			meta: {scope: 'ACCOUNT'},
			userId,
		})

	/** Wrap in Effect.gen to provide the Hashing service to the internal Effects */
	return yield* Effect.gen(function* () {
		/** Verify the password against the stored hash */
		const isPasswordVerified = yield* verifyTarget(passwordHash, password)

		if (!isPasswordVerified)
			return yield* opsFailure({
				failureCause: 'WRONG_PASSWORD',
				userId,
				rateAllowance: 4,
				message: PASSWORD_REVERIFY_GENERIC_FAILURE_MESSAGE,
			})

		/** Best-effort: a rehash failure must not block the mint below */
		if (needsRehash(passwordHash)) {
			yield* rehashPassword({userId, password, passwordHash}).pipe(
				Effect.catchCause((cause) =>
					Effect.logWarning('Failed to rehash the password after reverify', {
						operation: 'rehashPassword',
						...extractErrorProps(cause),
					}),
				),
			)
		}

		const db = yield* DB

		/**
		 * Lock the user row and re-check the generation before minting. The lock
		 * covers the mint itself, so a password change, email change, or
		 * sign-out-all cannot commit between the check and the sudo lease.
		 */
		return yield* retryTransientOrArchiveRace(
			db.transaction((tx) =>
				Effect.gen(function* () {
					yield* assertAuthGeneration({userId, expectedAuthGeneration: authGeneration, tx})
					yield* assertLiveSessionForUpdate({sessionId: session.id, userId, tx})

					/** The verified password proves this network for the account. */
					yield* recordTrustedSource({userId, ipAddress, tx})

					const sudoExpiresAt = DateTime.add(yield* DateTime.now, {
						milliseconds: SUDO_EXPIRATION_WINDOW,
					})

					/** Generate a new access token for the live session with verifiedAt set to now */
					const tokenData = yield* generateAccessToken({
						userId,
						sessionId: session.id,
						sudoExpiresAt,
					})

					return {...tokenData, sudoExpiresAt}
				}),
			),
		).pipe(
			Effect.catchTag('AuthGenerationChangedError', () =>
				opsFailure({
					failureCause: 'AUTH_GENERATION_CHANGED',
					userId,
					rateAllowance: Infinity,
					message: PASSWORD_REVERIFY_GENERIC_FAILURE_MESSAGE,
				}),
			),
		)
	}).pipe(
		// oxlint-disable-next-line effecttsgo/strict-effect-provide
		Effect.provide(HashingStub.layer(userHasherKey(userId))),
	)
})

export const passwordReverify = createOpsFn({
	fn: _passwordReverify,
	label: 'AUTH_STRATEGIES_PASSWORD_REVERIFY',
})
