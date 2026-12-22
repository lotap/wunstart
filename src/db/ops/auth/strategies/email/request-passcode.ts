import {EffectDrizzleQueryError} from 'drizzle-orm/effect-core'
import {Effect, Schema} from 'effect'
import type {SchemaError} from 'effect/Schema'

import {claimAndCaptureEvaluatedAt} from '#/db/helpers/evaluated-at-fns.ts'
import {ipNetwork} from '#/db/helpers/ip-network.ts'
import {lockScopeKey, lockScopes} from '#/db/helpers/lock-scopes-fns.ts'
import {DB} from '#/db/index.ts'
import * as anonsQueries from '#/db/models/anons/queries.ts'
import * as emailVerificationsCascades from '#/db/models/email-verifications/cascades.ts'
import {PASSCODE_EXPIRATION} from '#/db/models/email-verifications/consts.ts'
import * as emailVerificationsQueries from '#/db/models/email-verifications/queries.ts'
import * as trustedSourcesUsersQueries from '#/db/models/trusted-sources---users/queries.ts'
import * as usersQueries from '#/db/models/users/queries.ts'
import {createOpsFn} from '#/db/ops/_create-ops-fn.ts'
import {checkCurrentBansAndExcessiveActivities} from '#/db/ops/_current-bans-and-excessive-activities.ts'
import {extractPgCode} from '#/db/ops/_extract-pg-error.ts'
import {retryTransientDb} from '#/db/ops/_retry.ts'
import {authAttemptAllowanceFailure} from '#/db/ops/auth-attempt-allowance-error.ts'
import {
	enforceAccountAuthAttemptAllowance,
	skipsCredentialAttempt,
} from '#/db/ops/auth/_attempt-allowance.ts'
import {assertAuthGeneration} from '#/db/ops/auth/_auth-generation.ts'
import {userHasherKey} from '#/db/ops/auth/_hasher-key.ts'
import {hashTarget} from '#/db/ops/auth/_hashing.ts'
import {generateNumericCode} from '#/db/ops/auth/_numeric-code.ts'
import {withPreAuthHashing} from '#/db/ops/auth/_pre-auth-hasher.ts'
import {
	ANON_SESSION_EXPIRED_MESSAGE,
	AUTH_ATTEMPT_ALLOWANCE_EXHAUSTED_MESSAGE,
} from '#/db/ops/auth/messages.ts'
import {
	assertLiveSessionForUpdate,
	verifyLiveSession,
} from '#/db/ops/auth/sessions/_verify-live-session.ts'
import type {AnonTokenPayloadCustomClaims} from '#/db/ops/auth/tokens/_anon-token.ts'
import {formatBanCooldownMessage} from '#/db/ops/bans/ban-cooldown.ts'
import {
	extractErrorProps,
	allowRatePerWindow,
	createOpsFailure,
	OpsErrorSchema,
	opsFailure,
} from '#/db/ops/ops-error.ts'
import {rateLimitFailure} from '#/db/ops/rate-limit-error.ts'
import {HashingStub} from '#/db/ops/service-bindings.ts'
import {EmailService} from '#/email/service.ts'
import {renderEmailAlreadyInUse} from '#/email/templates/email-already-in-use.tsx'
import {renderNoAccountFound} from '#/email/templates/no-account-found.tsx'
import {renderVerificationEmail} from '#/email/templates/verify-email.tsx'
import type {PasscodeIntent} from '#/isomorphic/validations/auth.ts'

import {
	EMAIL_REQUEST_GENERIC_FAILURE_MESSAGE,
	PASSCODE_SEND_FAILED_MESSAGE,
	PASSCODE_TOO_SOON_MESSAGE,
} from './_messages.ts'
import {PASSCODE_SENDS_PER_WINDOW} from './consts.ts'

/**
 * The registered Anon claim outlived its `anons` row. The caller mints a fresh
 * identity and retries once; the class is the control-flow signal, while
 * `failureCause` remains audit text.
 */
export class AnonNotFoundError extends Schema.TaggedError<
	AnonNotFoundError,
	{readonly brand: unique symbol}
>()('AnonNotFoundError', OpsErrorSchema) {}

const anonNotFoundFailure = createOpsFailure(AnonNotFoundError)

/**
 * A foreign-key violation on the insert can mean the registered anon row
 * vanished after the pre-check. The catch below asks whether that row is gone;
 * SQLSTATE 23503 excludes NOT NULL and CHECK violations, which stay internal.
 */
const isForeignKeyViolation = (error: EffectDrizzleQueryError | SchemaError) =>
	Schema.is(EffectDrizzleQueryError)(error) && extractPgCode(error) === '23503'

const _emailRequestPasscode = Effect.fn('emailRequestPasscode')(function* ({
	input: {email, intent},
	anonTokenPayload,
	userId,
	refreshToken,
	ipAddress,
}: {
	input: {email?: string; intent: (typeof PasscodeIntent)['Type']}
	anonTokenPayload: AnonTokenPayloadCustomClaims | null
	userId?: string
	refreshToken?: string
	ipAddress: string
}) {
	if (!userId && !anonTokenPayload)
		return yield* opsFailure({
			failureCause: 'INVALID_PARAMS',
			message: 'must provide either anonTokenPayload or userId',
		})

	if (userId && anonTokenPayload)
		return yield* opsFailure({
			failureCause: 'INVALID_PARAMS',
			message: 'must provide either anonTokenPayload or userId, not both',
		})

	if (intent === 'email-change' && !userId)
		return yield* opsFailure({
			failureCause: 'INVALID_PARAMS',
			message: EMAIL_REQUEST_GENERIC_FAILURE_MESSAGE,
		})

	/** Only registered anons have a database row, so only their id may populate the FK column */
	const registeredAnonId = anonTokenPayload?.registered ? anonTokenPayload.id : undefined

	if (!email && !userId)
		return yield* opsFailure({
			failureCause: 'INVALID_PARAMS',
			anonId: registeredAnonId,
			message: 'input: email is required when userId is absent',
		})

	/**
	 * User-keyed requests (reverify, email change) must come from a live refresh
	 * session, not just a still-valid access token. These paths send account
	 * mail, so a device revoked elsewhere must not be able to trigger them until
	 * the 15-minute access token and 5-minute sudo lease expire.
	 *
	 * Capture the auth generation before liveness so the locked write below
	 * serializes against a concurrent password/email change or sign-out-all.
	 */
	let sessionGuard: {userId: string; sessionId: string; authGeneration: number} | undefined

	if (userId) {
		const [entryIdentity] = yield* usersQueries.selectAuthGeneration({id: userId})

		/** A missing refresh token is a wiring error, not a dead session; fail as a defect. */
		if (!refreshToken)
			return yield* Effect.die(new Error('emailRequestPasscode: userId requires a refreshToken'))

		const session = yield* verifyLiveSession({refreshToken, userId})

		if (!entryIdentity)
			return yield* opsFailure({
				failureCause: 'USER_NOT_FOUND',
				/** meta, not the userId column: the referenced user may no longer exist, which would violate the FK */
				meta: {userId},
				rateAllowance: 6,
				message: EMAIL_REQUEST_GENERIC_FAILURE_MESSAGE,
			})

		sessionGuard = {
			userId,
			sessionId: session.id,
			authGeneration: entryIdentity.authGeneration,
		}
	}

	/**
	 * Accepted residual: the unauthenticated request path (no `userId`, tied to
	 * an existing user’s email) is outside the user-row lock below. An in-flight
	 * request can still mint an anon-keyed row for the old email after an email
	 * change or recovery revert; inbox control already permits a fresh sign-up,
	 * so that is not an authorization bypass. Only signed-in issuance is
	 * generation-locked; this comment does not claim the anonymous path is.
	 */

	/**
	 * The registered claim is a cached assertion, not a guarantee: a token can
	 * outlive its row (cross-database dev cookie, branch reset, archive race). Check
	 * before hashing so a stale claim fails as a recoverable auth state, not an FK
	 * write after an Argon2 round-trip and email render.
	 */
	if (registeredAnonId) {
		const [anon] = yield* anonsQueries.select({id: registeredAnonId})

		if (!anon)
			return yield* anonNotFoundFailure({
				failureCause: 'ANON_NOT_FOUND',
				rateAllowance: Infinity,
				meta: {anonId: registeredAnonId},
				message: ANON_SESSION_EXPIRED_MESSAGE,
			})
	}

	/** Rate-limit check against IP, Anon, and credential churn; USER bans never gate auth sends. */
	const currentBansAndExcessiveActivities = yield* checkCurrentBansAndExcessiveActivities({
		ipAddress,
		anonId: registeredAnonId,
		failedCredential: email,
	})

	const credentialBanActive = currentBansAndExcessiveActivities.some(
		(element) => element.scope === 'FAILED_CREDENTIAL',
	)

	const otherBanActive = currentBansAndExcessiveActivities.some(
		(element) => element.scope !== 'FAILED_CREDENTIAL',
	)

	/**
	 * An unauthenticated request for an existing account gets the same
	 * trusted-source escape as password sign-in and passcode verification for the
	 * credential ban; IP/Anon bans, resend floor, send weight, and request lanes
	 * still apply. Authenticated requests, unknown emails, and new sign-up accounts
	 * keep the strict check.
	 *
	 * Accepted residual: this lookup is an advisory pre-check, not a guarantee.
	 * The trusted source can expire or be archived after it resolves and before
	 * the code is hashed/rendered, the verification row is inserted, or the email
	 * is sent, so an in-flight request may still send one code. That is accepted
	 * because passcode verification re-checks the credential ban and trusted
	 * source before authenticating (the email never grants sign-in by itself), and
	 * the send path stays bounded by IP/Anon bans, the resend floor, send weight,
	 * and request lanes. A database check cannot be atomic with the external email
	 * send; a late recheck would only narrow the window.
	 */
	let knownNetworkUser: {hasTrustedSource: boolean} | undefined

	if (!userId && credentialBanActive && email) {
		const [user] = yield* trustedSourcesUsersQueries.selectUserWithTrustedSourceByEmail({
			email,
			network: ipNetwork(ipAddress),
		})

		knownNetworkUser = user
	}

	if (
		otherBanActive ||
		(credentialBanActive && !skipsCredentialAttempt({user: knownNetworkUser, ipAddress}))
	)
		return yield* rateLimitFailure({
			message: formatBanCooldownMessage(currentBansAndExcessiveActivities),
			/** Denial payload omits failedCredential, so weight routes to IP scope; meta keeps the email for audit */
			meta: {credential: email},
			anonId: registeredAnonId,
			userId,
		})

	/** Get the user's email if it's undefined */
	let derivedEmail = email

	if (!derivedEmail && userId) {
		const [user] = yield* usersQueries.select({id: userId})

		if (!user)
			return yield* opsFailure({
				failureCause: 'USER_NOT_FOUND',
				/** meta, not the userId column: the referenced user may no longer exist, which would violate the FK */
				meta: {userId},
				rateAllowance: 6,
				message: EMAIL_REQUEST_GENERIC_FAILURE_MESSAGE,
			})
		derivedEmail = user.email
	}

	/** email is guaranteed at this point: it's either provided, or derived from the user's notNull email */
	if (!derivedEmail)
		return yield* opsFailure({
			failureCause: 'MISSING_EMAIL',
			message: EMAIL_REQUEST_GENERIC_FAILURE_MESSAGE,
		})

	/**
	 * Signed-in sends use the account attempt allowance (before hashing/sending)
	 * instead of USER ban weight; unauthenticated sends keep the IP/Anon/credential
	 * ban path and per-code resend cooldown unchanged.
	 */
	if (userId) {
		const accountAttempt = yield* enforceAccountAuthAttemptAllowance({userId})

		if (!accountAttempt.allowed)
			return yield* authAttemptAllowanceFailure({
				message: AUTH_ATTEMPT_ALLOWANCE_EXHAUSTED_MESSAGE,
				meta: {scope: 'ACCOUNT'},
				userId,
			})
	}

	/** Generate a uniform 6-digit verification code. */
	const code = generateNumericCode(6)

	return yield* Effect.gen(function* () {
		/** Hash the passcode using Argon2id */
		const passcodeHash = yield* userId
			? hashTarget(code).pipe(
					// oxlint-disable-next-line effecttsgo/strict-effect-provide
					Effect.provide(HashingStub.layer(userHasherKey(userId))),
				)
			: hashTarget(code).pipe(withPreAuthHashing(ipAddress))

		type VerificationInput =
			| {email: string; passcodeHash: string; anonId: string; userId: null}
			| {email: string; passcodeHash: string; anonId: null; userId: string}

		type VerificationInputWithEvaluatedAt = Parameters<typeof emailVerificationsQueries.insert>[0]

		const verificationInput: VerificationInput | undefined = registeredAnonId
			? {email: derivedEmail, anonId: registeredAnonId, userId: null, passcodeHash}
			: userId
				? {email: derivedEmail, anonId: null, userId, passcodeHash}
				: undefined

		const verificationWithEvaluatedAt = (
			input: VerificationInput,
			evaluatedAt: Date,
		): VerificationInputWithEvaluatedAt =>
			input.anonId !== null
				? {...input, anonId: input.anonId, userId: null, evaluatedAt}
				: {...input, anonId: null, userId: input.userId, evaluatedAt}

		if (!verificationInput)
			return yield* opsFailure({
				failureCause: 'INVALID_PARAMS',
				anonId: registeredAnonId,
				userId,
				message: 'must provide either anonTokenPayload or userId',
			})

		let recipientExists = true
		let emailTakenByAnotherAccount = false

		if (intent !== 'reverify') {
			const [existingUser] = yield* usersQueries.selectByEmail({email: derivedEmail})
			recipientExists = existingUser !== undefined
			emailTakenByAnotherAccount =
				intent === 'email-change' && existingUser !== undefined && existingUser.id !== userId
		}

		const {send, appUrl} = yield* EmailService

		/**
		 * Only anon-keyed rows verify against the anon cookie; a User’s row
		 * verifies from any signed-in device.
		 */
		const anonBound = Boolean(registeredAnonId)

		/**
		 * Resolve which email to send. The row is always minted and the response
		 * shape is always the same, so neither timing nor delivery state leaks
		 * whether the address is registered. Only the inbox owner sees the
		 * flow-aware copy: an unknown sign-in address gets instructions, and an
		 * email-change target owned by another account gets an already-in-use
		 * notice. Both still hash and mint the row for timing and resend parity.
		 */
		const renderEmail = () => {
			if (intent === 'sign-in' && !recipientExists) return renderNoAccountFound(appUrl)

			if (emailTakenByAnotherAccount) return renderEmailAlreadyInUse(appUrl)

			let variant: 'signup' | 'signin' | 'signup-existing' | 'email-change' = 'signin'

			if (intent === 'sign-up') {
				variant = recipientExists ? 'signup-existing' : 'signup'
			} else if (intent === 'email-change') {
				variant = 'email-change'
			}

			return renderVerificationEmail({
				code,
				appUrl,
				variant,
				anonBound,
				expiresIn: PASSCODE_EXPIRATION,
			})
		}

		/**
		 * Render the email before the verification row commits: a
		 * render failure fails the operation
		 */
		const {html, text, subject} = yield* Effect.tryPromise({
			try: renderEmail,
			catch: (cause) =>
				opsFailure({
					failureCause: 'EMAIL_RENDER',
					userId,
					meta: extractErrorProps(cause),
					message: EMAIL_REQUEST_GENERIC_FAILURE_MESSAGE,
				}),
		})

		/**
		 * Upsert the verification row inside the authoritative transaction.
		 * Hashing and render stay outside; signed-in writes lock the user row and
		 * assert the captured generation first, so a concurrent credential change,
		 * removal, or sign-out-all sweep cannot miss a row inserted afterwards.
		 * The logical email/identity claim serializes the missing-row insert, and
		 * the existing row is locked when present. For a missing row, lock the
		 * active Anon row FOR KEY SHARE before capturing time so a concurrent
		 * retirement's FK wait cannot outlive the code-expiry decision; the single
		 * evaluation time is then captured after all waits and drives both the
		 * rotation guard and written expiry. The anon foreign-key backstop asks
		 * whether the anon row vanished after a savepoint rollback.
		 */
		const db = yield* DB

		const [data] = yield* retryTransientDb(
			db.transaction((tx) =>
				Effect.gen(function* () {
					if (sessionGuard) {
						yield* assertAuthGeneration({
							userId: sessionGuard.userId,
							expectedAuthGeneration: sessionGuard.authGeneration,
							tx,
						})
						yield* assertLiveSessionForUpdate({
							sessionId: sessionGuard.sessionId,
							userId: sessionGuard.userId,
							tx,
						})
					}

					const owner = verificationInput.anonId
						? `anon:${verificationInput.anonId}`
						: `user:${verificationInput.userId}`

					const {claimed: locked, evaluatedAt} = yield* claimAndCaptureEvaluatedAt(
						tx,
						Effect.gen(function* () {
							yield* lockScopes(
								[lockScopeKey('email_verification', owner, verificationInput.email.toLowerCase())],
								tx,
							)

							/** Lock an existing generation before choosing rotate versus insert. */
							const [lockedRow] = yield* emailVerificationsQueries.lockByEmailAndEntityId(
								verificationInput,
								tx,
							)

							if (registeredAnonId && !lockedRow) {
								const [anon] = yield* anonsQueries.lockActiveForKeyShare({id: registeredAnonId}, tx)

								if (!anon)
									return yield* anonNotFoundFailure({
										failureCause: 'ANON_NOT_FOUND',
										rateAllowance: Infinity,
										meta: {anonId: registeredAnonId},
										message: ANON_SESSION_EXPIRED_MESSAGE,
									})
							}

							return lockedRow
						}),
					)

					const verification = verificationWithEvaluatedAt(verificationInput, evaluatedAt)

					if (locked)
						return yield* emailVerificationsQueries.rotateExpiringCodeByEmail(verification, tx)

					return yield* tx
						.transaction((savepointTx) =>
							emailVerificationsQueries.insert(verification, savepointTx),
						)
						.pipe(
							Effect.catchTag('EffectDrizzleQueryError', (drizzleError) => {
								if (!registeredAnonId || !isForeignKeyViolation(drizzleError))
									return Effect.fail(drizzleError)

								return Effect.gen(function* () {
									const [anon] = yield* anonsQueries.select({id: registeredAnonId}, tx)

									/** The row is still there, so another constraint failed; keep it internal */
									if (anon) return yield* drizzleError

									return yield* anonNotFoundFailure({
										failureCause: 'ANON_NOT_FOUND',
										rateAllowance: Infinity,
										meta: {anonId: registeredAnonId},
										message: ANON_SESSION_EXPIRED_MESSAGE,
									})
								})
							}),
						)
				}),
			),
		).pipe(
			Effect.catchTag('AuthGenerationChangedError', () =>
				opsFailure({
					failureCause: 'AUTH_GENERATION_CHANGED',
					userId,
					rateAllowance: Infinity,
					message: EMAIL_REQUEST_GENERIC_FAILURE_MESSAGE,
				}),
			),
		)

		/**
		 * A refused resend is a self-throttle, not a failed credential: the row is
		 * younger than the resend floor, nothing was mailed, and the message tells
		 * the caller to wait. Charge no ban weight — a burst of clicks in a stale
		 * tab must not ban the account — and leave request-rate limiting to the
		 * per-network middleware. The insert above is the authoritative throttle, so a
		 * concurrent re-request still hashes and lands here.
		 */
		if (!data)
			return yield* opsFailure({
				anonId: registeredAnonId,
				userId,
				failedCredential: derivedEmail,
				failureCause: 'TOO_SOON_SINCE_LAST_SEND',
				rateAllowance: Infinity,
				message: PASSCODE_TOO_SOON_MESSAGE,
			})

		/**
		 * The email is the deliverable. A send failure retires the verification
		 * intent (so a retry can mint a fresh code immediately) and fails the
		 * operation: the user must be told the code never went out instead of
		 * waiting for one that will never arrive.
		 *
		 * The retirement is guarded by the passcode hash just minted, so a
		 * concurrent rotation that replaced the row is left alone. It is itself
		 * best-effort: an infrastructure failure here must not mask the
		 * EMAIL_SEND error the user needs to see. A row that survives the
		 * attempt can delay an immediate retry behind TOO_SOON_SINCE_LAST_SEND,
		 * which is acceptable relative to hiding the real failure.
		 */
		yield* send({to: derivedEmail, subject, html, text}).pipe(
			Effect.catchTag('EmailSendError', (error) =>
				Effect.gen(function* () {
					yield* emailVerificationsCascades.archiveWithPasscode({id: data.id, passcodeHash}).pipe(
						retryTransientDb,
						Effect.catchTags({
							ArchiveNotFoundError: () => Effect.void,
							ArchiveCountMismatchError: () => Effect.void,
						}),
						Effect.ignore({
							log: true,
							message: 'Failed to retire the verification intent after a send failure',
						}),
					)

					return yield* opsFailure({
						failureCause: 'EMAIL_SEND',
						anonId: registeredAnonId,
						userId,
						failedCredential: derivedEmail,
						meta: {transport: error.transport, code: error.code, kind: error.kind},
						message: PASSCODE_SEND_FAILED_MESSAGE,
					})
				}),
			),
		)

		return {
			...data,
			/**
			 * `PASSCODE_SENDS_PER_WINDOW` sends per activity window per network/identity
			 * still feed IP/Anon ban weight. Auth logging excludes USER scope, so a
			 * signed-in send weighs on IP only; the ACCOUNT attempt allowance above is
			 * the per-account email-send bound and is checked before hashing/sending.
			 */
			logging: {anonId: registeredAnonId, weight: allowRatePerWindow(PASSCODE_SENDS_PER_WINDOW)},
		}
	})
})

export const emailRequestPasscode = createOpsFn({
	fn: _emailRequestPasscode,
	label: 'AUTH_STRATEGIES_EMAIL_REQUEST_PASSCODE',
})
