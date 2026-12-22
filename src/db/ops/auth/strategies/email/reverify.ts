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
import {recordTrustedSource} from '#/db/ops/auth/_trusted-sources.ts'
import {SUDO_EXPIRATION_WINDOW} from '#/db/ops/auth/consts.ts'
import {
	AUTH_ATTEMPT_ALLOWANCE_EXHAUSTED_MESSAGE,
	GENERIC_AUTH_FAILURE_MESSAGE,
} from '#/db/ops/auth/messages.ts'
import {
	assertLiveSessionForUpdate,
	verifyLiveSession,
} from '#/db/ops/auth/sessions/_verify-live-session.ts'
import {generateAccessToken} from '#/db/ops/auth/tokens/_access-token.ts'
import {formatBanCooldownMessage} from '#/db/ops/bans/ban-cooldown.ts'
import {opsFailure} from '#/db/ops/ops-error.ts'
import {rateLimitFailure} from '#/db/ops/rate-limit-error.ts'
import {HashingStub} from '#/db/ops/service-bindings.ts'
import type {PasscodeCredentials} from '#/isomorphic/validations/auth.ts'

import {burnPasscode} from './_burn-passcode.ts'
import {verify} from './_verify.ts'

/**
 * Verify a signed-in user with a passcode.
 * If it's valid create a fresh access token with a new sudoExpiresAt date
 */
const _emailReverify = Effect.fn('emailReverify')(function* ({
	input: {passcode},
	ipAddress,
	userId,
	refreshToken,
}: {
	input: (typeof PasscodeCredentials)['Type']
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
	 * with an emailed passcode and never create a session row to revoke.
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
			message: GENERIC_AUTH_FAILURE_MESSAGE,
		})

	const {email: userEmail, authGeneration} = user

	/** Bound account credential presentations before hashing; USER weight is never charged. */
	const accountAttempt = yield* enforceAccountAuthAttemptAllowance({userId})

	if (!accountAttempt.allowed)
		return yield* authAttemptAllowanceFailure({
			message: AUTH_ATTEMPT_ALLOWANCE_EXHAUSTED_MESSAGE,
			meta: {scope: 'ACCOUNT'},
			userId,
		})

	/**
	 * Verify the passcode outside any transaction. The attempt is reserved before the
	 * hash, so a wrong code is already counted when the failure is raised; a verified
	 * code proceeds to the authoritative transaction, which burns the row
	 */
	const verification = yield* verify({email: userEmail, passcode, userId, ipAddress})

	const db = yield* DB

	return yield* retryTransientOrArchiveRace(
		db.transaction((tx) =>
			Effect.gen(function* () {
				/**
				 * Re-check the generation under the user row lock before burning or
				 * minting. A password change, email change, or sign-out-all that
				 * committed during the passcode hash must not yield a sudo lease.
				 */
				yield* assertAuthGeneration({
					userId,
					expectedAuthGeneration: authGeneration,
					tx,
				})
				yield* assertLiveSessionForUpdate({sessionId: session.id, userId, tx})

				/** Burn the passcode so it cannot be reused. Fails if a concurrent submission or rotation got there first */
				yield* burnPasscode({
					verification,
					userId,
					email: userEmail,
					tx,
				})

				/** The verified passcode proves this network for the account. */
				yield* recordTrustedSource({userId, ipAddress, tx})

				const now = yield* DateTime.now
				const sudoExpiresAt = DateTime.add(now, {milliseconds: SUDO_EXPIRATION_WINDOW})

				/** Generate a new access token for the live session with verifiedAt set to now */
				const tokenData = yield* generateAccessToken({
					userId,
					sessionId: session.id,
					sudoExpiresAt,
				})

				return {...tokenData, sudoExpiresAt}
			}).pipe(
				// oxlint-disable-next-line effecttsgo/strict-effect-provide
				Effect.provide(HashingStub.layer(userHasherKey(userId))),
			),
		),
	).pipe(
		Effect.catchTag('AuthGenerationChangedError', () =>
			opsFailure({
				failureCause: 'AUTH_GENERATION_CHANGED',
				userId,
				rateAllowance: Infinity,
				message: GENERIC_AUTH_FAILURE_MESSAGE,
			}),
		),
	)
})

export const emailReverify = createOpsFn({
	fn: _emailReverify,
	label: 'AUTH_STRATEGIES_EMAIL_REVERIFY',
})
