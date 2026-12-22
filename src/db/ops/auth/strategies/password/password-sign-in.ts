import {DateTime, Effect} from 'effect'

import {ipNetwork} from '#/db/helpers/ip-network.ts'
import {DB} from '#/db/index.ts'
import * as trustedSourcesUsersQueries from '#/db/models/trusted-sources---users/queries.ts'
import {createOpsFn} from '#/db/ops/_create-ops-fn.ts'
import {checkCurrentBansAndExcessiveActivities} from '#/db/ops/_current-bans-and-excessive-activities.ts'
import {retryTransientOrArchiveRace} from '#/db/ops/_retry.ts'
import {authAttemptAllowanceFailure} from '#/db/ops/auth-attempt-allowance-error.ts'
import {
	enforceAuthAttemptAllowance,
	skipsCredentialAttempt,
} from '#/db/ops/auth/_attempt-allowance.ts'
import {userHasherKey} from '#/db/ops/auth/_hasher-key.ts'
import {DUMMY_ARGON2_HASH, verifyTarget} from '#/db/ops/auth/_hashing.ts'
import {withPreAuthHashing} from '#/db/ops/auth/_pre-auth-hasher.ts'
import {recordTrustedSource} from '#/db/ops/auth/_trusted-sources.ts'
import {formatUserAgent} from '#/db/ops/auth/_user-agent.ts'
import {retireAnon} from '#/db/ops/auth/anons/_retire-anon.ts'
import {SUDO_EXPIRATION_WINDOW} from '#/db/ops/auth/consts.ts'
import {AUTH_ATTEMPT_ALLOWANCE_EXHAUSTED_MESSAGE} from '#/db/ops/auth/messages.ts'
import {createSession} from '#/db/ops/auth/sessions/_create-session.ts'
import {generateAccessToken} from '#/db/ops/auth/tokens/_access-token.ts'
import type {AnonTokenPayloadCustomClaims} from '#/db/ops/auth/tokens/_anon-token.ts'
import {generateNonce} from '#/db/ops/auth/tokens/_refresh-token.ts'
import {formatBanCooldownMessage} from '#/db/ops/bans/ban-cooldown.ts'
import {opsFailure} from '#/db/ops/ops-error.ts'
import {rateLimitFailure} from '#/db/ops/rate-limit-error.ts'
import {HashingStub} from '#/db/ops/service-bindings.ts'
import {EmailRenderError, EmailService} from '#/email/service.ts'
import {renderSignInNotification} from '#/email/templates/sign-in-notification.tsx'
import {EmailPasswordCredentials} from '#/isomorphic/validations/auth.ts'

import {needsRehash} from './_check-rehash.ts'
import {PASSWORD_SIGN_IN_GENERIC_FAILURE_MESSAGE} from './_messages.ts'

/** Burn equivalent hashing work for unknown or passwordless users, keyed by network. */
const verifyDummyPassword = (password: string, ipAddress: string) =>
	verifyTarget(DUMMY_ARGON2_HASH, password).pipe(withPreAuthHashing(ipAddress))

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
			message: formatBanCooldownMessage(currentBansAndExcessiveActivities),
			/** Denial payload omits failedCredential, so weight routes to IP scope; meta keeps the email for audit */
			meta: {credential: email},
			anonId: registeredAnonId,
		})

	/** Attempt to find the user for the given credentials */
	const [user] = yield* trustedSourcesUsersQueries.selectUserWithTrustedSourceByEmail({
		email,
		network: ipNetwork(ipAddress),
	})

	/**
	 * If the credential has bans or excessive activities AND this is not a
	 * trusted source for an existing user, reject with rateLimitFailure before
	 * running Argon2id. This allows a legitimate user on a trusted network to sign
	 * in during a brute-force attack, while routing unknown-network denial weight
	 * to IP_ADDRESS scope without extending the credential ban or burning
	 * AuthHasher DO CPU.
	 */
	if (
		currentBansAndExcessiveActivities.filter((element) => element.scope === 'FAILED_CREDENTIAL')
			.length &&
		!skipsCredentialAttempt({user, ipAddress})
	)
		return yield* rateLimitFailure({
			message: formatBanCooldownMessage(currentBansAndExcessiveActivities),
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

	const {id: userId, passwordHash, email: userEmail, authGeneration} = user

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
		 * If the user’s auth generation moved after the password was verified,
		 * no session is written: the revocation won.
		 */
		const sessionResult = yield* retryTransientOrArchiveRace(
			db.transaction((tx) =>
				Effect.gen(function* () {
					/**
					 * Create the session and archive the Anon token concurrently; the
					 * access token needs the transaction-returned session id.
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

					/** The verified password proves this network for the account. */
					yield* recordTrustedSource({userId, ipAddress, tx})

					const access = yield* generateAccessToken({
						userId,
						sessionId: session.id,
						sudoExpiresAt: DateTime.add(now, {milliseconds: SUDO_EXPIRATION_WINDOW}),
					})

					return {session, access, retiredAnon}
				}),
			),
		).pipe(
			Effect.catchTag('AuthGenerationChangedError', () =>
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

		return {
			user: {userId, email: userEmail},
			session,
			access,
			/** Host-owned hand-off; passwordHash is the compare-and-swap guard. */
			passwordRehash: needsRehash(passwordHash) ? {userId, passwordHash} : null,
			logging: {anonId: null, anonsArchiveId: retiredAnon.archiveId, userId},
		}
	})
})

export const passwordSignIn = createOpsFn({
	fn: _passwordSignIn,
	label: 'AUTH_STRATEGIES_PASSWORD_SIGN_IN',
})
