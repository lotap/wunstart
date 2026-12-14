import {DateTime, Effect} from 'effect'

import {DB, dbLayer} from '#/db/index.ts'
import * as sessionsUsersQueries from '#/db/models/sessions---users/queries.ts'
import {createOpsFn} from '#/db/ops/_create-ops-fn.ts'
import {checkCurrentBansAndExcessiveActivities} from '#/db/ops/_current-bans-and-excessive-activities.ts'
import {retryTransientOrArchiveRace} from '#/db/ops/_retry.ts'
import {authAttemptAllowanceFailure} from '#/db/ops/auth-attempt-allowance-error.ts'
import {
	enforceAuthAttemptAllowance,
	skipsCredentialAttempt,
} from '#/db/ops/auth/_attempt-allowance.ts'
import {formatBanRetryWait} from '#/db/ops/auth/_ban-retry-wait.ts'
import {userHasherKey} from '#/db/ops/auth/_hasher-key.ts'
import {DUMMY_ARGON2_HASH, verifyTarget} from '#/db/ops/auth/_hashing.ts'
import {withPreAuthHashing} from '#/db/ops/auth/_pre-auth-hasher.ts'
import {formatUserAgent} from '#/db/ops/auth/_user-agent.ts'
import {retireAnon} from '#/db/ops/auth/anons/_retire-anon.ts'
import {SUDO_EXPIRATION_WINDOW} from '#/db/ops/auth/consts.ts'
import {AUTH_ATTEMPT_ALLOWANCE_EXHAUSTED_MESSAGE} from '#/db/ops/auth/messages.ts'
import {createSession} from '#/db/ops/auth/sessions/_create-session.ts'
import {generateAccessToken} from '#/db/ops/auth/tokens/_access-token.ts'
import type {AnonTokenPayloadCustomClaims} from '#/db/ops/auth/tokens/_anon-token.ts'
import {generateNonce} from '#/db/ops/auth/tokens/_refresh-token.ts'
import {opsFailure} from '#/db/ops/ops-error.ts'
import {rateLimitFailure} from '#/db/ops/rate-limit-error.ts'
import {HashingStub} from '#/db/ops/service-bindings.ts'
import {EmailRenderError, EmailService} from '#/email/service.ts'
import {renderSignInNotification} from '#/email/templates/sign-in-notification.tsx'
import {EmailPasswordCredentials} from '#/isomorphic/validations/auth.ts'

import {needsRehash} from './_check-rehash.ts'
import {PASSWORD_SIGN_IN_GENERIC_FAILURE_MESSAGE} from './_messages.ts'
import {rehashPassword} from './_rehash-password.ts'

/**
 * Burn the same Wasm work as a real password check on paths with no hash to
 * verify, keeping sign-in latency uniform for unknown and passwordless emails.
 * Sharded by the caller's network, never the target user's.
 */
const verifyDummyPassword = (password: string, ipAddress: string) =>
	verifyTarget(DUMMY_ARGON2_HASH, password).pipe(withPreAuthHashing(ipAddress))

/**
 * Rehash after sign-in has succeeded, in a runtime of its own: `runOp` tears
 * the op’s layers down when the op returns, so a forked effect would not
 * survive. `waitUntil` keeps the Workers request alive until the promise
 * settles, and a failed hand-off or rehash is logged generically so it never
 * fails or delays the response.
 */
const schedulePasswordRehash = (params: {userId: string; password: string; passwordHash: string}) =>
	Effect.gen(function* () {
		const rehash = rehashPassword(params).pipe(
			// oxlint-disable-next-line effecttsgo/strict-effect-provide
			Effect.provide([dbLayer, HashingStub.layer(userHasherKey(params.userId))]),
			Effect.catchCause(() => Effect.logWarning('Failed to rehash the password after sign-in')),
		)

		// Intentionally a separate runtime: the op’s runtime and layers are torn down on return
		// @effect-diagnostics-next-line runEffectInsideEffect:off
		const promise = Effect.runPromise(rehash)

		yield* Effect.promise(() => import('cloudflare:workers')).pipe(
			Effect.flatMap(({waitUntil}) => Effect.sync(() => waitUntil(promise))),
			Effect.catchCause(() =>
				Effect.logWarning('Failed to schedule the password rehash after sign-in'),
			),
		)
	})

/**
 * Authenticate a user and start an associated session.
 *
 * WARNING: The activitiesLog/rate-limiting mechanism has inherent attack vectors
 * An attacker could continuously submit credentials to hog db resources and drive up costs
 * If that becomes a problem, some solutions are:
 *   move the server behind a firewall/proxy
 *   add a (captcha) challenge for bot detection
 *   use a materialized view and/or store the results in a cache
 *   add better rate-limiting using in-memory storage
 */
const _passwordSignIn = Effect.fn('passwordSignIn')(function* ({
	input: {email, password},
	ipAddress,
	userAgent,
	country,
	city,
	region,
	timezone,
	anonTokenPayload,
}: {
	input: (typeof EmailPasswordCredentials)['Type']
	ipAddress: string
	userAgent: string
	country: string
	city: string | null
	region: string | null
	timezone: string | null
	anonTokenPayload: AnonTokenPayloadCustomClaims
}) {
	const registeredAnonId = anonTokenPayload.registered ? anonTokenPayload.id : undefined

	/** Before processing, check if the ip address or email should be ratelimited */
	const currentBansAndExcessiveActivities = yield* checkCurrentBansAndExcessiveActivities({
		ipAddress,
		anonId: registeredAnonId,
		failedCredential: email,
	})

	/**
	 * If active bans or excessive activities are found for the ip address
	 * log the activity as a rate limit failure and return a generic error
	 */
	if (
		currentBansAndExcessiveActivities.filter((element) => element.scope !== 'FAILED_CREDENTIAL')
			.length
	)
		return yield* rateLimitFailure({
			message: formatBanRetryWait(currentBansAndExcessiveActivities),
			/** Denial payload omits failedCredential, so weight routes to IP scope; meta keeps the email for audit */
			meta: {credential: email},
			anonId: registeredAnonId,
		})

	/** Attempt to find the user for the given credentials */
	const [user] = yield* sessionsUsersQueries.selectUserWithKnownIpByEmail({email, ipAddress})

	/**
	 * If the credential has bans or excessive activities AND this is not a known
	 * network for an existing user, reject with rateLimitFailure before running
	 * Argon2id. This allows a legitimate user on a known network to sign in during
	 * a brute-force attack, while routing unknown-network denial weight to
	 * IP_ADDRESS scope without extending the credential ban or burning AuthHasher
	 * DO CPU.
	 */
	if (
		currentBansAndExcessiveActivities.filter((element) => element.scope === 'FAILED_CREDENTIAL')
			.length &&
		!skipsCredentialAttempt({user, ipAddress})
	)
		return yield* rateLimitFailure({
			message: formatBanRetryWait(currentBansAndExcessiveActivities),
			/** Denial payload omits failedCredential, so weight routes to IP scope; meta keeps the email for audit */
			meta: {credential: email},
			anonId: registeredAnonId,
		})

	/** Upsert before hashing; a network denial short-circuits the email allowance */
	const {allowed} = yield* enforceAuthAttemptAllowance({
		ipAddress,
		email,
		user,
	})

	if (!allowed)
		return yield* authAttemptAllowanceFailure({
			message: AUTH_ATTEMPT_ALLOWANCE_EXHAUSTED_MESSAGE,
			/** Allowance-exhausted denials carry weight 0; meta keeps the email for audit only */
			meta: {credential: email},
			anonId: registeredAnonId,
		})

	/** If no user is found, run dummy verification for timing uniformity, then fail */
	if (!user) {
		yield* verifyDummyPassword(password, ipAddress)

		return yield* opsFailure({
			failureCause: 'USER_NOT_FOUND',
			failedCredential: email,
			anonId: registeredAnonId,
			rateAllowance: 10,
			message: PASSWORD_SIGN_IN_GENERIC_FAILURE_MESSAGE,
		})
	}

	const {id: userId, passwordHash, email: userEmail, sessionGeneration} = user

	if (!passwordHash) {
		yield* verifyDummyPassword(password, ipAddress)

		return yield* opsFailure({
			failureCause: 'NO_PASSWORD_ON_USER',
			failedCredential: email,
			anonId: registeredAnonId,
			rateAllowance: 10,
			message: PASSWORD_SIGN_IN_GENERIC_FAILURE_MESSAGE,
		})
	}

	return yield* Effect.gen(function* () {
		const isPasswordVerified = yield* verifyTarget(passwordHash, password).pipe(
			withPreAuthHashing(ipAddress),
		)

		if (!isPasswordVerified)
			return yield* opsFailure({
				failureCause: 'WRONG_PASSWORD',
				failedCredential: email,
				anonId: registeredAnonId,
				rateAllowance: 10,
				message: PASSWORD_SIGN_IN_GENERIC_FAILURE_MESSAGE,
			})

		const db = yield* DB
		const now = yield* DateTime.now

		/**
		 * Generate the refresh nonce/hash through the AuthHasher DO before the
		 * transaction opens. Hashing must never run inside a database transaction
		 */
		const {nonce, nonceHash} = yield* generateNonce().pipe(
			// oxlint-disable-next-line effecttsgo/strict-effect-provide
			Effect.provide(HashingStub.layer(userHasherKey(userId))),
		)

		/**
		 * Wrap the auth processes in a transaction
		 *
		 * A failed createSession must not leave the anon retired with no session
		 * behind it. The archive is append-only and `retireAnon` recovers an
		 * existing row on replay, so this is about atomicity, not uniqueness.
		 *
		 * If the user’s identity generation moved after the password was verified,
		 * no session is written: the revocation won.
		 */
		const sessionResult = yield* retryTransientOrArchiveRace(
			db.transaction((tx) =>
				Effect.gen(function* () {
					/**
					 * Create the session and archive the Anon token concurrently; the
					 * access token needs the committed session id.
					 */
					const [session, retiredAnon] = yield* Effect.all(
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
									expectedSessionGeneration: sessionGeneration,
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

					const access = yield* generateAccessToken({
						userId,
						sessionId: session.id,
						sudoExpiresAt: DateTime.add(now, {milliseconds: SUDO_EXPIRATION_WINDOW}),
					})

					return {session, access, retiredAnon}
				}),
			),
		).pipe(
			Effect.catchTag('SessionGenerationChangedError', () =>
				opsFailure({
					failureCause: 'SESSION_REVOKED_DURING_SIGN_IN',
					/** The password was correct; the identity changed before the insert. Audit only, no ban weight */
					meta: {credential: email},
					anonId: registeredAnonId,
					rateAllowance: Infinity,
					message: PASSWORD_SIGN_IN_GENERIC_FAILURE_MESSAGE,
				}),
			),
		)

		const {session, access, retiredAnon} = sessionResult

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

		/**
		 * Only a successful sign-in reaches this point: schedule the rehash after
		 * the session work and outside the response path, so a params bump cannot
		 * make a successful sign-in measurably slower than a failed one.
		 */
		if (needsRehash(passwordHash)) yield* schedulePasswordRehash({userId, password, passwordHash})

		return {
			user: {userId, email: userEmail},
			session,
			access,
			logging: {anonId: null, anonsArchiveId: retiredAnon.archiveId, userId},
		}
	})
})

export const passwordSignIn = createOpsFn({
	fn: _passwordSignIn,
	label: 'AUTH_STRATEGIES_PASSWORD_SIGN_IN',
})
