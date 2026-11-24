import {DateTime, Effect} from 'effect'

import {DB} from '#/db/index.ts'
import * as sessionsCascades from '#/db/models/sessions/cascades.ts'
import * as usersQueries from '#/db/models/users/queries.ts'
import {createOpsFn} from '#/db/ops/_create-ops-fn.ts'
import {checkCurrentBansAndExcessiveActivities} from '#/db/ops/_current-bans-and-excessive-activities.ts'
import {retryTransientOrArchiveRace} from '#/db/ops/_retry.ts'
import {hashTarget} from '#/db/ops/auth/_hashing.ts'
import {formatUserAgent} from '#/db/ops/auth/_user-agent.ts'
import {GENERIC_AUTH_FAILURE_MESSAGE, VERIFICATION_EXPIRED_MESSAGE} from '#/db/ops/auth/messages.ts'
import {verifyLiveSession} from '#/db/ops/auth/sessions/_verify-live-session.ts'
import {generateAnonToken} from '#/db/ops/auth/tokens/_anon-token.ts'
import {opsFailure} from '#/db/ops/ops-error.ts'
import {rateLimitFailure} from '#/db/ops/rate-limit-error.ts'
import {HashingStub} from '#/db/ops/service-bindings.ts'
import {EmailRenderError, EmailService} from '#/email/service.ts'
import {renderPasswordChangeConfirmation} from '#/email/templates/password-change-confirmation.tsx'
import {PasswordChangeCredentials} from '#/isomorphic/validations/auth.ts'

const _passwordChange = Effect.fn('passwordChange')(function* ({
	input: {password, signOutAllSessions},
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
	/** Ensure the refresh-token session is still live, not just the access token */
	yield* verifyLiveSession({refreshToken, userId})

	/** Ensure sudo privileges have not expired */
	if (!sudoExpiresAt || DateTime.isPastUnsafe(sudoExpiresAt)) {
		return yield* opsFailure({
			failureCause: 'STALE_VERIFICATION',
			userId,
			message: VERIFICATION_EXPIRED_MESSAGE,
		})
	}

	/** Before processing, check if the ip address or user should be ratelimited */
	const currentBansAndExcessiveActivities = yield* checkCurrentBansAndExcessiveActivities({
		ipAddress,
		userId,
	})

	/**
	 * If active bans or excessive activities are found for the ip address
	 * log the activity as a rate limit failure and return a generic error
	 */
	if (currentBansAndExcessiveActivities.length)
		return yield* rateLimitFailure({message: GENERIC_AUTH_FAILURE_MESSAGE, userId})

	return yield* Effect.gen(function* () {
		const passwordHash = yield* hashTarget(password)

		const db = yield* DB

		/**
		 * Update the hash and bump the identity generation in one transaction, so
		 * a sign-in that verified the old password cannot insert a session after
		 * this commits. When requested, archive every active session for this user,
		 * including the one that made this request, so an attacker holding any of
		 * them loses access. A concurrent archive can make the delete remove fewer
		 * rows than the select found; `retryTransientOrArchiveRace` retries that
		 * mismatch in a fresh transaction instead of committing a duplicate
		 */
		const rowData = yield* retryTransientOrArchiveRace(
			db.transaction((tx) =>
				Effect.gen(function* () {
					const [updatedUser] = yield* usersQueries.updatePasswordHash(
						{id: userId, passwordHash},
						tx,
					)

					if (!updatedUser)
						return yield* opsFailure({
							failureCause: 'PASSWORD_HASH_UPDATE_FAILED',
							rateAllowance: 6,
							message: GENERIC_AUTH_FAILURE_MESSAGE,
						})

					yield* usersQueries.incrementSessionGeneration({id: userId}, tx)

					if (signOutAllSessions)
						yield* sessionsCascades
							.archiveByUser({userId}, {tx})
							.pipe(Effect.catchTag('ArchiveNotFoundError', () => Effect.void))

					return updatedUser
				}),
			),
		)

		const anonToken = signOutAllSessions
			? yield* generateAnonToken({
					ipAddresses: [ipAddress],
					userAgents: [userAgent],
					countries: [country],
					cities: city ? [city] : [],
					regions: region ? [region] : [],
				})
			: undefined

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
						occurredAt: rowData.updatedAt,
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

			yield* send({to: rowData.email, subject, html, text})
		}).pipe(
			Effect.ignore({log: true, message: 'Failed to dispatch the password change confirmation'}),
		)

		/**
		 * The anon token lets the server fn fall back to an anonymous identity
		 * after clearing the now-dead auth cookies. `undefined` keeps the op's
		 * output shape uniform for callers when sessions were left untouched
		 */
		return {anonToken}
	}).pipe(
		// oxlint-disable-next-line effecttsgo/strict-effect-provide
		Effect.provide(HashingStub.layer(userId)),
	)
})

export const passwordChange = createOpsFn({
	fn: _passwordChange,
	label: 'AUTH_STRATEGIES_PASSWORD_CHANGE',
})
