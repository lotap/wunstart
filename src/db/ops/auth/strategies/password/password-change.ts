import {Effect, type DateTime} from 'effect'

import {DB} from '#/db/index.ts'
import * as usersQueries from '#/db/models/users/queries.ts'
import {createOpsFn} from '#/db/ops/_create-ops-fn.ts'
import {retryTransientOrArchiveRace} from '#/db/ops/_retry.ts'
import {assertAccountChangeAllowed} from '#/db/ops/auth/_assert-account-change.ts'
import {assertAuthGeneration} from '#/db/ops/auth/_auth-generation.ts'
import {userHasherKey} from '#/db/ops/auth/_hasher-key.ts'
import {hashTarget} from '#/db/ops/auth/_hashing.ts'
import {retireUserPasscodes} from '#/db/ops/auth/_retire-user-passcodes.ts'
import {formatUserAgent} from '#/db/ops/auth/_user-agent.ts'
import {GENERIC_AUTH_FAILURE_MESSAGE} from '#/db/ops/auth/messages.ts'
import {reissueSession} from '#/db/ops/auth/sessions/_reissue-session.ts'
import {assertLiveSessionForUpdate} from '#/db/ops/auth/sessions/_verify-live-session.ts'
import {generateNonce} from '#/db/ops/auth/tokens/_refresh-token.ts'
import {opsFailure} from '#/db/ops/ops-error.ts'
import {HashingStub} from '#/db/ops/service-bindings.ts'
import {EmailRenderError, EmailService} from '#/email/service.ts'
import {renderPasswordChangeConfirmation} from '#/email/templates/password-change-confirmation.tsx'
import {PasswordChangeCredentials} from '#/isomorphic/validations/auth.ts'

const _passwordChange = Effect.fn('passwordChange')(function* ({
	input: {password, signOutOtherSessions},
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
	input: (typeof PasswordChangeCredentials)['Type']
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
	const [entryIdentity] = yield* usersQueries.selectAuthGeneration({id: userId})

	const session = yield* assertAccountChangeAllowed({
		ipAddress,
		userId,
		refreshToken,
		sudoExpiresAt,
	})

	if (!entryIdentity)
		return yield* opsFailure({
			failureCause: 'USER_NOT_FOUND',
			meta: {userId},
			rateAllowance: 4,
			message: GENERIC_AUTH_FAILURE_MESSAGE,
		})

	return yield* Effect.gen(function* () {
		const passwordHash = yield* hashTarget(password)
		const sessionNonce = signOutOtherSessions ? yield* generateNonce() : null

		const db = yield* DB

		/**
		 * Update the hash, bump the auth generation, archive every outstanding
		 * email passcode, and, unless `signOutOtherSessions` is false, archive every
		 * session and reissue this device in one transaction. The bump rejects a
		 * sign-in that verified the old password before this commit; the session
		 * archive removes every session that already existed; the passcode archive
		 * makes a code minted before the change unredeemable. A concurrent archive
		 * can make a delete remove fewer rows than its select found;
		 * `retryTransientOrArchiveRace` retries that mismatch in a fresh transaction
		 * instead of committing a duplicate
		 */
		const {updatedUser, reissued} = yield* retryTransientOrArchiveRace(
			db.transaction((tx) =>
				Effect.gen(function* () {
					/** A revocation or identity change that committed after the read wins */
					yield* assertAuthGeneration({
						userId,
						expectedAuthGeneration: entryIdentity.authGeneration,
						tx,
					})
					yield* assertLiveSessionForUpdate({sessionId: session.id, userId, tx})

					const [updated] = yield* usersQueries.updatePasswordHash({id: userId, passwordHash}, tx)

					if (!updated)
						return yield* opsFailure({
							failureCause: 'PASSWORD_HASH_UPDATE_FAILED',
							rateAllowance: 6,
							message: GENERIC_AUTH_FAILURE_MESSAGE,
						})

					const [generation] = yield* usersQueries.incrementAuthGeneration({id: userId}, tx)

					if (!generation)
						return yield* Effect.die(new Error('Problem incrementing auth generation'))

					/** Every outstanding code dies with the password, whether or not sessions do */
					yield* retireUserPasscodes({userId, emails: [updated.email]}, {tx})

					const replacement = sessionNonce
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

					return {updatedUser: updated, reissued: replacement}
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

		/**
		 * Send a confirmation email as a side-effect
		 *
		 * Don't fail whole operation on missend, but log the failure
		 */
		yield* Effect.gen(function* () {
			const {send, appUrl} = yield* EmailService

			const {html, text, subject} = yield* Effect.tryPromise({
				try: () =>
					renderPasswordChangeConfirmation({
						appUrl,
						ipAddress,
						occurredAt: updatedUser.updatedAt,
						country,
						city,
						region,
						timezone,
						device: formatUserAgent(userAgent),
					}),
				catch: (cause) =>
					new EmailRenderError({
						message: cause instanceof Error ? cause.message : String(cause),
					}),
			})

			yield* send({to: updatedUser.email, subject, html, text})
		}).pipe(
			Effect.ignore({log: true, message: 'Failed to dispatch the password change confirmation'}),
		)

		return {
			reissued,
			signOutOtherSessions,
			logging: {meta: {signOutOtherSessions}},
		}
	}).pipe(
		// oxlint-disable-next-line effecttsgo/strict-effect-provide
		Effect.provide(HashingStub.layer(userHasherKey(userId))),
	)
})

export const passwordChange = createOpsFn({
	fn: _passwordChange,
	label: 'AUTH_STRATEGIES_PASSWORD_CHANGE',
})
