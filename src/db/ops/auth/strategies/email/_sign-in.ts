import {DateTime, Effect} from 'effect'

import {DB} from '#/db/index.ts'
import {retryTransientOrArchiveRace} from '#/db/ops/_retry.ts'
import {assertAuthGeneration} from '#/db/ops/auth/_auth-generation.ts'
import {userHasherKey} from '#/db/ops/auth/_hasher-key.ts'
import {recordTrustedSource} from '#/db/ops/auth/_trusted-sources.ts'
import {formatUserAgent} from '#/db/ops/auth/_user-agent.ts'
import {retireAnon} from '#/db/ops/auth/anons/_retire-anon.ts'
import {SUDO_EXPIRATION_WINDOW} from '#/db/ops/auth/consts.ts'
import {createSession} from '#/db/ops/auth/sessions/_create-session.ts'
import {generateAccessToken} from '#/db/ops/auth/tokens/_access-token.ts'
import {generateNonce} from '#/db/ops/auth/tokens/_refresh-token.ts'
import {opsFailure} from '#/db/ops/ops-error.ts'
import {HashingStub} from '#/db/ops/service-bindings.ts'
import {EmailRenderError, EmailService} from '#/email/service.ts'
import {renderSignInNotification} from '#/email/templates/sign-in-notification.tsx'

import {burnPasscode} from './_burn-passcode.ts'
import {EMAIL_VERIFY_GENERIC_FAILURE_MESSAGE} from './_messages.ts'
import type {VerifyPasscodeContext} from './_verify-passcode-context.ts'
import {verify} from './_verify.ts'

export const signInWithVerifiedCode = Effect.fn('emailVerifyPasscode.signIn')(function* ({
	verification,
	user,
	ctx: {email, ipAddress, userAgent, country, city, region, timezone, anonTokenPayload},
}: {
	verification: Effect.Success<ReturnType<typeof verify>>
	user: {
		id: string
		email: string
		authGeneration: number
	}
	ctx: VerifyPasscodeContext
}) {
	const {id: userId, email: userEmail, authGeneration} = user

	return yield* Effect.gen(function* () {
		/**
		 * Generate the refresh nonce/hash through the AuthHasher DO before the
		 * transaction opens. Hashing must never run inside a database transaction
		 */
		const {nonce, nonceHash} = yield* generateNonce()

		const now = yield* DateTime.now

		const db = yield* DB

		const {session, access, retiredAnon} = yield* retryTransientOrArchiveRace(
			db.transaction((tx) =>
				Effect.gen(function* () {
					/**
					 * Lock the User row before the verification row. Signed-in passcode
					 * requests lock the User and Session rows before claiming the
					 * verification row; taking it first here inverts that order and can
					 * deadlock. The assertion also rejects a credential change committed
					 * after verification before any passcode is burned.
					 */
					yield* assertAuthGeneration({userId, expectedAuthGeneration: authGeneration, tx})

					/**
					 * Burn the passcode so it cannot be reused. Fails if a concurrent
					 * submission or rotation got there first. Must run before retireAnon so
					 * the anon cascade finds the archive row
					 */
					yield* burnPasscode({
						verification,
						anonId: anonTokenPayload.id,
						userId,
						email,
						tx,
					})

					/**
					 * Create the session and archive the Anon token concurrently; the
					 * access token needs the transaction-returned session id.
					 */
					const [createdSession, anonArchive] = yield* Effect.all(
						[
							createSession(
								{
									userId,
									ipAddress,
									userAgent,
									country,
									city,
									region,
									nonce,
									nonceHash,
									expectedAuthGeneration: authGeneration,
								},
								tx,
							),
							retireAnon(
								{tokenData: anonTokenPayload, userId, ipAddress, userAgent, country, city, region},
								tx,
							),
						],
						{concurrency: 'unbounded'},
					)

					/** The verified passcode proves this network for the account. */
					yield* recordTrustedSource({userId, ipAddress, tx})

					const accessToken = yield* generateAccessToken({
						userId,
						sessionId: createdSession.id,
						sudoExpiresAt: DateTime.add(now, {
							milliseconds: SUDO_EXPIRATION_WINDOW,
						}),
					})

					return {session: createdSession, access: accessToken, retiredAnon: anonArchive}
				}),
			),
		).pipe(
			Effect.catchTag('AuthGenerationChangedError', () =>
				opsFailure({
					failureCause: 'SESSION_REVOKED_DURING_SIGN_IN',
					/** The passcode was valid; the identity changed before the insert. Audit only, no ban weight */
					meta: {credential: email},
					anonId: anonTokenPayload.registered ? anonTokenPayload.id : undefined,
					rateAllowance: Infinity,
					message: EMAIL_VERIFY_GENERIC_FAILURE_MESSAGE,
				}),
			),
		)

		/**
		 * Send a notification email as a side-effect
		 *
		 * Don't fail whole operation on missend, but log the failure
		 */
		yield* Effect.gen(function* () {
			const {send, appUrl} = yield* EmailService

			const {html, text, subject} = yield* Effect.tryPromise({
				try: () =>
					renderSignInNotification({
						appUrl,
						ipAddress,
						occurredAt: DateTime.toDate(now),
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

			yield* send({to: userEmail, subject, html, text})
		}).pipe(Effect.ignore({log: true, message: 'Failed to dispatch the sign-in notification'}))

		return {
			session,
			access,
			logging: {anonId: null, anonsArchiveId: retiredAnon.archiveId, userId},
		}
	}).pipe(
		// oxlint-disable-next-line effecttsgo/strict-effect-provide
		Effect.provide(HashingStub.layer(userHasherKey(userId))),
	)
})
