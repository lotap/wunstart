import {Effect, type DateTime} from 'effect'

import {DB} from '#/db/index.ts'
import * as usersQueries from '#/db/models/users/queries.ts'
import {createOpsFn} from '#/db/ops/_create-ops-fn.ts'
import {extractPgError} from '#/db/ops/_extract-pg-error.ts'
import {retryTransientOrArchiveRace} from '#/db/ops/_retry.ts'
import {assertAccountChangeAllowed} from '#/db/ops/auth/_assert-account-change.ts'
import {assertSessionGeneration} from '#/db/ops/auth/_session-generation.ts'
import {formatUserAgent} from '#/db/ops/auth/_user-agent.ts'
import {EMAIL_UNCHANGED_MESSAGE, GENERIC_AUTH_FAILURE_MESSAGE} from '#/db/ops/auth/messages.ts'
import {reissueSession} from '#/db/ops/auth/sessions/_reissue-session.ts'
import {burnPasscode} from '#/db/ops/auth/strategies/email/_burn-passcode.ts'
import {verify} from '#/db/ops/auth/strategies/email/_verify.ts'
import {generateNonce} from '#/db/ops/auth/tokens/_refresh-token.ts'
import {opsFailure} from '#/db/ops/ops-error.ts'
import {HashingStub} from '#/db/ops/service-bindings.ts'
import {EmailRenderError, EmailService} from '#/email/service.ts'
import {renderEmailChangeConfirmation} from '#/email/templates/email-change-confirmation.tsx'
import {EmailChangeCredentials} from '#/isomorphic/validations/auth.ts'

const _emailChange = Effect.fn('emailChange')(function* ({
	input: {email: newEmail, passcode, signOutAllSessions},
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
	yield* assertAccountChangeAllowed({ipAddress, userId, refreshToken, sudoExpiresAt})

	/** Find the user by id */
	const [user] = yield* usersQueries.select({id: userId})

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

	/**
	 * Verify the passcode outside any transaction. Wrong codes persist their attempt
	 * and fail here; only a verified code proceeds to the authoritative transaction.
	 * The row is keyed by the NEW email + userId, proving control of the new address
	 */
	const verification = yield* verify({email: newEmail, passcode, userId})

	const signOutAll = signOutAllSessions !== false

	const db = yield* DB

	return yield* Effect.gen(function* () {
		const sessionNonce = signOutAll ? yield* generateNonce() : null

		return yield* retryTransientOrArchiveRace(
			db.transaction((tx) =>
				Effect.gen(function* () {
					/** A revocation or identity change that committed after the read wins */
					yield* assertSessionGeneration({
						userId,
						expectedSessionGeneration: user.sessionGeneration,
						tx,
					})

					/** Burn the passcode so it cannot be reused. Fails if a concurrent submission or reset got there first */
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

					/**
					 * Identity changed: bump the generation so a sign-in that verified the
					 * old address before this commit cannot insert a session afterwards,
					 * then, when requested, revoke every existing session and reissue this
					 * device
					 */
					const [generation] = yield* usersQueries.incrementSessionGeneration({id: userId}, tx)

					if (!generation)
						return yield* Effect.die(new Error('Problem incrementing session generation'))

					const reissued = sessionNonce
						? yield* reissueSession(
								{
									userId,
									expectedSessionGeneration: generation.sessionGeneration,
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
					 * Notify the OLD address as a side-effect so a takeover victim learns
					 * the account moved. Don't fail the operation on missend, but log it
					 */
					yield* Effect.gen(function* () {
						const {send, appUrl} = yield* EmailService

						const {html, text, subject} = yield* Effect.tryPromise({
							try: () =>
								renderEmailChangeConfirmation({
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

						yield* send({to: user.email, subject, html, text})
					}).pipe(
						Effect.ignore({log: true, message: 'Failed to dispatch the email change confirmation'}),
					)

					return {
						email: rowData.email,
						reissued,
						signOutAllSessions: signOutAll,
						logging: {meta: {signOutAllSessions: signOutAll}},
					}
				}),
			),
		).pipe(
			Effect.catchTag('SessionGenerationChangedError', () =>
				opsFailure({
					failureCause: 'SESSION_GENERATION_CHANGED',
					userId,
					rateAllowance: Infinity,
					message: GENERIC_AUTH_FAILURE_MESSAGE,
				}),
			),
		)
	}).pipe(
		// oxlint-disable-next-line effecttsgo/strict-effect-provide
		Effect.provide(HashingStub.layer(userId)),
	)
})

export const emailChange = createOpsFn({
	fn: _emailChange,
	label: 'AUTH_USERS_EMAIL_CHANGE',
})
