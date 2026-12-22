import {Effect, type DateTime} from 'effect'

import {DB} from '#/db/index.ts'
import {RECOVERY_CODE_LENGTH} from '#/db/models/email-change-recoveries/consts.ts'
import * as usersQueries from '#/db/models/users/queries.ts'
import {createOpsFn} from '#/db/ops/_create-ops-fn.ts'
import {extractPgError} from '#/db/ops/_extract-pg-error.ts'
import {retryTransientOrArchiveRace} from '#/db/ops/_retry.ts'
import {authAttemptAllowanceFailure} from '#/db/ops/auth-attempt-allowance-error.ts'
import {assertAccountChangeAllowed} from '#/db/ops/auth/_assert-account-change.ts'
import {enforceAccountAuthAttemptAllowance} from '#/db/ops/auth/_attempt-allowance.ts'
import {assertAuthGeneration} from '#/db/ops/auth/_auth-generation.ts'
import {userHasherKey} from '#/db/ops/auth/_hasher-key.ts'
import {hashTarget} from '#/db/ops/auth/_hashing.ts'
import {generateNumericCode} from '#/db/ops/auth/_numeric-code.ts'
import {retireUserPasscodes} from '#/db/ops/auth/_retire-user-passcodes.ts'
import {
	AUTH_ATTEMPT_ALLOWANCE_EXHAUSTED_MESSAGE,
	EMAIL_UNCHANGED_MESSAGE,
	GENERIC_AUTH_FAILURE_MESSAGE,
} from '#/db/ops/auth/messages.ts'
import {reissueSession} from '#/db/ops/auth/sessions/_reissue-session.ts'
import {assertLiveSessionForUpdate} from '#/db/ops/auth/sessions/_verify-live-session.ts'
import {burnPasscode} from '#/db/ops/auth/strategies/email/_burn-passcode.ts'
import {verify} from '#/db/ops/auth/strategies/email/_verify.ts'
import {generateNonce} from '#/db/ops/auth/tokens/_refresh-token.ts'
import {opsFailure} from '#/db/ops/ops-error.ts'
import {HashingStub} from '#/db/ops/service-bindings.ts'
import {EmailChangeCredentials} from '#/isomorphic/validations/auth.ts'

import {applyEmailChangeAnchor} from './_email-change-anchor.ts'
import {
	sendEmailChangeConfirmation,
	sendEmailChangeRecoveryCode,
	sendEmailChangeRecoveryNotice,
} from './_email-change-notifications.ts'

const _emailChange = Effect.fn('emailChange')(function* ({
	input: {email: newEmail, passcode, signOutOtherSessions},
	ipAddress,
	userAgent,
	country,
	city,
	region,
	timezone,
	userId,
	sudoExpiresAt,
	refreshToken,
}: {
	input: (typeof EmailChangeCredentials)['Type']
	ipAddress: string
	userAgent: string
	country: string
	city: string | null
	region: string | null
	timezone: string | null
	userId: string
	sudoExpiresAt?: DateTime.Utc
	refreshToken: string
}) {
	/**
	 * Capture the generation before checking that the session is live. A sign-out
	 * before the check fails it; a sign-out after fails the locked session
	 * revalidation in the transaction (sign-out-all also changes the generation).
	 * Reading later would let a just-revoked session look valid.
	 */
	const [user] = yield* usersQueries.select({id: userId})

	const session = yield* assertAccountChangeAllowed({
		ipAddress,
		userId,
		refreshToken,
		sudoExpiresAt,
	})

	if (!user)
		return yield* opsFailure({
			failureCause: 'USER_NOT_FOUND',
			/** meta, not the userId column: the referenced user may no longer exist, which would violate the FK */
			meta: {userId},
			rateAllowance: 4,
			message: GENERIC_AUTH_FAILURE_MESSAGE,
		})

	/** The Email validator lowercases, so a case-insensitive compare is exact */
	if (user.email.toLowerCase() === newEmail.toLowerCase())
		return yield* opsFailure({
			failureCause: 'NOTHING_TO_UPDATE',
			userId,
			message: EMAIL_UNCHANGED_MESSAGE,
		})

	/** Bound account credential presentations before hashing; USER weight is never charged. */
	const accountAttempt = yield* enforceAccountAuthAttemptAllowance({userId})

	if (!accountAttempt.allowed)
		return yield* authAttemptAllowanceFailure({
			message: AUTH_ATTEMPT_ALLOWANCE_EXHAUSTED_MESSAGE,
			meta: {scope: 'ACCOUNT'},
			userId,
		})

	/**
	 * Verify the passcode outside any transaction. Wrong codes persist their attempt
	 * and fail here; only a verified code proceeds to the authoritative transaction.
	 * The row is keyed by the NEW email + userId, proving control of the new address
	 */
	const verification = yield* verify({email: newEmail, passcode, userId, ipAddress})

	const db = yield* DB

	return yield* Effect.gen(function* () {
		const sessionNonce = signOutOtherSessions ? yield* generateNonce() : null

		/**
		 * Hash the recovery code before the transaction opens. The code is only
		 * used when this change arms a new anchor, but the hash must not hold a
		 * transaction across the Durable Object round-trip. A kept anchor discards
		 * it; a post-commit send failure leaves the anchor resendable.
		 */
		const recoveryCode = generateNumericCode(RECOVERY_CODE_LENGTH)
		const recoveryCodeHash = yield* hashTarget(recoveryCode)

		const result = yield* retryTransientOrArchiveRace(
			db.transaction((tx) =>
				Effect.gen(function* () {
					/** A revocation or identity change that committed after the read wins */
					yield* assertAuthGeneration({
						userId,
						expectedAuthGeneration: user.authGeneration,
						tx,
					})
					yield* assertLiveSessionForUpdate({sessionId: session.id, userId, tx})

					/** Burn the passcode so it cannot be reused. Fails if a concurrent submission or rotation got there first */
					yield* burnPasscode({
						verification,
						userId,
						email: newEmail,
						tx,
					})

					/**
					 * The lower(email) unique index is authoritative for taken addresses.
					 * A race lost here surfaces as a generic error so callers cannot
					 * enumerate which addresses are registered
					 */
					const [rowData] = yield* usersQueries.updateEmail({id: userId, email: newEmail}, tx).pipe(
						Effect.catchTag('EffectDrizzleQueryError', (drizzleError) => {
							if (extractPgError(drizzleError) === 'UniqueViolation')
								return Effect.succeed([] as const)

							return Effect.fail(drizzleError)
						}),
					)

					if (!rowData)
						return yield* opsFailure({
							failureCause: 'EMAIL_UPDATE_FAILED',
							userId,
							failedCredential: newEmail,
							rateAllowance: 6,
							message: GENERIC_AUTH_FAILURE_MESSAGE,
						})

					/** Every remaining code for the user or either address — including the old one — dies with the change */
					yield* retireUserPasscodes({userId, emails: [user.email, newEmail]}, {tx})

					/**
					 * Auth state changed: bump the generation so a sign-in that verified the
					 * old address before this commit cannot insert a session afterwards,
					 * then, when requested, revoke every existing session and reissue this
					 * device.
					 */
					const [generation] = yield* usersQueries.incrementAuthGeneration({id: userId}, tx)

					if (!generation)
						return yield* Effect.die(new Error('Problem incrementing auth generation'))

					const reissued = sessionNonce
						? yield* reissueSession(
								{
									userId,
									expectedAuthGeneration: generation.authGeneration,
									ipAddress,
									userAgent,
									country,
									city,
									region,
									...sessionNonce,
								},
								tx,
							)
						: null

					/**
					 * Arm, keep, or clear the recovery anchor last, after the session
					 * archive/reissue waits, in the same transaction as the address
					 * change. It is anchored to the pre-change address, never to the
					 * address this change adds; the clear delete rechecks the window at
					 * execution time so an expiry during the change retries as the
					 * archive-and-arm branch.
					 */
					const anchor = yield* applyEmailChangeAnchor({
						userId,
						previousEmail: user.email,
						newEmail,
						codeHash: recoveryCodeHash,
						tx,
					})

					return {
						email: rowData.email,
						previousEmail: user.email,
						updatedAt: rowData.updatedAt,
						anchor,
						reissued,
						signOutOtherSessions,
					}
				}),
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

		const context = {
			occurredAt: result.updatedAt,
			ipAddress,
			userAgent,
			country,
			city,
			region,
			timezone,
		}

		/**
		 * The previous address learns the account moved unless it is the anchor
		 * address itself; that address receives the anchor’s own message below
		 * instead of a duplicate confirmation. A send failure never fails the
		 * change; the anchor stays resendable from the recovery page.
		 */
		if (result.previousEmail.toLowerCase() !== result.anchor.anchorEmail.toLowerCase())
			yield* sendEmailChangeConfirmation({to: result.previousEmail, ...context}).pipe(
				Effect.ignore({log: true, message: 'Failed to dispatch the email change confirmation'}),
			)

		switch (result.anchor.kind) {
			case 'created':
				yield* sendEmailChangeRecoveryCode({
					to: result.anchor.anchorEmail,
					code: recoveryCode,
					windowExpiresAt: result.anchor.windowExpiresAt,
					timezone,
				}).pipe(
					Effect.ignore({
						log: true,
						message: 'Failed to dispatch the email change recovery code',
					}),
				)
				break
			case 'kept':
				yield* sendEmailChangeRecoveryNotice({
					to: result.anchor.anchorEmail,
					windowExpiresAt: result.anchor.windowExpiresAt,
					...context,
				}).pipe(
					Effect.ignore({
						log: true,
						message: 'Failed to dispatch the email change recovery notice',
					}),
				)
				break
			case 'cleared':
				/**
				 * The new address already received the verification email, and
				 * the previous address got its notice above. No extra recovery mail.
				 */
				break
		}

		return {
			email: result.email,
			reissued: result.reissued,
			signOutOtherSessions: result.signOutOtherSessions,
			logging: {
				meta: {
					signOutOtherSessions: result.signOutOtherSessions,
					recoveryAnchor: result.anchor.kind,
				},
			},
		}
	}).pipe(
		// oxlint-disable-next-line effecttsgo/strict-effect-provide
		Effect.provide(HashingStub.layer(userHasherKey(userId))),
	)
})

export const emailChange = createOpsFn({
	fn: _emailChange,
	label: 'AUTH_USERS_EMAIL_CHANGE',
})
