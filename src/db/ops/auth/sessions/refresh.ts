import {DateTime, Effect, Option, Schema} from 'effect'

import {
	captureEvaluatedAt,
	claimAndCaptureEvaluatedAt,
	isLiveAt,
} from '#/db/helpers/evaluated-at-fns.ts'
import {DB} from '#/db/index.ts'
import * as sessionsQueries from '#/db/models/sessions/queries.ts'
import * as usersQueries from '#/db/models/users/queries.ts'
import {createOpsFn} from '#/db/ops/_create-ops-fn.ts'
import {checkCurrentBansAndExcessiveActivities} from '#/db/ops/_current-bans-and-excessive-activities.ts'
import {retryRollbackSafeDb, retryTransientDb} from '#/db/ops/_retry.ts'
import {userHasherKey} from '#/db/ops/auth/_hasher-key.ts'
import {verifyTarget} from '#/db/ops/auth/_hashing.ts'
import {formatUserAgent} from '#/db/ops/auth/_user-agent.ts'
import {generateAccessToken} from '#/db/ops/auth/tokens/_access-token.ts'
import {hkdfFailure, jwtFailureVerdict} from '#/db/ops/auth/tokens/_jwt-utils.ts'
import {
	generateRefreshGraceToken,
	extractRefreshGraceToken,
	noncesMatch,
} from '#/db/ops/auth/tokens/_refresh-grace-token.ts'
import {
	generateRefreshToken,
	type RefreshTokenPayloadCustomClaims,
} from '#/db/ops/auth/tokens/_refresh-token.ts'
import {GRACE_REPLAY_FAILURES} from '#/db/ops/auth/tokens/grace-token-policies.ts'
import {REFRESH_TOKEN_FAILURES} from '#/db/ops/auth/tokens/refresh-token-policies.ts'
import {authTokenFailure} from '#/db/ops/auth/tokens/token-error.ts'
import {formatBanCooldownMessage} from '#/db/ops/bans/ban-cooldown.ts'
import {rateLimitFailure} from '#/db/ops/rate-limit-error.ts'
import {HashingStub} from '#/db/ops/service-bindings.ts'
import {EmailRenderError, EmailService} from '#/email/service.ts'
import {renderSessionEndedNotification} from '#/email/templates/session-ended-notification.tsx'
import {SESSION_EXPIRED_MESSAGE} from '#/isomorphic/auth-messages.ts'

import {decodeRefreshSession} from './_refresh-session.ts'

/** Unexpected internal session state that prevents safe refresh resolution. Wrapped as INTERNAL_ERROR by createOpsFn */
class RefreshStateError extends Schema.TaggedError<
	RefreshStateError,
	{readonly brand: unique symbol}
>()('RefreshStateError', {
	message: Schema.String,
}) {}

type SessionRow = Effect.Success<
	ReturnType<typeof sessionsQueries.selectFromUnexpiredUnrevoked>
>[number]

/** Loads a session that is unexpired, unrevoked, and inside its absolute cap; fails with SESSION_NOT_FOUND if it's missing */
const getSessionRow = Effect.fn('getSessionRow')(function* (sessionId: string) {
	/** Find the session by id */
	const db = yield* DB
	const evaluatedAt = yield* captureEvaluatedAt(db)

	const [rowData] = yield* sessionsQueries.selectFromUnexpiredUnrevoked({
		id: sessionId,
		evaluatedAt,
	})

	/**
	 * The token verified before rotation began, so the caller held a genuine
	 * credential; the row was archived, revoked, or expired between the two
	 * reads. Charge no ban weight: this is the dead-session state, and a
	 * concurrent revoke must not ban the network.
	 */
	if (!rowData)
		return yield* authTokenFailure({
			failureCause: 'SESSION_NOT_FOUND',
			meta: {sessionId},
			rateAllowance: Infinity,
			message: SESSION_EXPIRED_MESSAGE,
		})

	return rowData
})

/**
 * Rotates the session to the next refresh generation (Compare And Swap on the current nonce) and
 * mints a fresh access/refresh token pair plus a grace token for the next rotation.
 *
 * The rotation and token signing run in one transaction while the session row
 * is locked, so a concurrent sign-out or credential change cannot commit
 * between the CAS and minting tokens for the dead row. The nonce hash and
 * grace-token encryption stay outside the transaction (Durable Object work).
 *
 * Returns none if the CAS missed (caller reloads and reclassifies).
 */
const attemptRotation = Effect.fn('attemptRotation')(function* ({
	nonce,
	rowData,
	ipAddress,
	userAgent,
	country,
	city,
	region,
}: {
	nonce: string
	rowData: SessionRow
	ipAddress: string
	userAgent: string
	country: string
	city: string | null
	region: string | null
}) {
	/** Ensure the refresh token matches the hashed one stored in the database */
	const isNonceVerified = yield* verifyTarget(rowData.nonceHash, nonce)

	if (!isNonceVerified)
		return yield* authTokenFailure({
			failureCause: 'WRONG_NONCE',
			rateAllowance: 4,
			message: SESSION_EXPIRED_MESSAGE,
		})

	/**
	 * Generate the successor nonce/hash and grace token before the transaction
	 * opens: hashing is Durable Object work and must not hold a database
	 * connection or row lock.
	 */
	const {
		token: graceToken,
		nonce: nextNonce,
		nonceHash: nextNonceHash,
	} = yield* generateRefreshGraceToken({
		generation: rowData.refreshGeneration + 1,
		previousNonce: nonce,
	})

	const db = yield* DB

	return yield* retryTransientDb(
		db.transaction((tx) =>
			Effect.gen(function* () {
				/**
				 * Lock the row by id, then re-read liveness from one statement
				 * snapshot after the lock wait: a wait can cross expiry or the
				 * absolute cap, and PostgreSQL may have evaluated the filtering
				 * statement before the wait.
				 */
				const {evaluatedAt} = yield* claimAndCaptureEvaluatedAt(
					tx,
					sessionsQueries.lockForUpdate({id: rowData.id}, tx),
				)

				const [locked] = yield* sessionsQueries.selectFromUnexpiredUnrevoked(
					{id: rowData.id, evaluatedAt},
					tx,
				)

				/** A missing, dead, or advanced row reloads and reclassifies. */
				if (
					!locked ||
					locked.userId !== rowData.userId ||
					locked.refreshGeneration !== rowData.refreshGeneration ||
					locked.nonceHash !== rowData.nonceHash
				)
					return Option.none()

				const [updatedSession] = yield* sessionsQueries.rotate(
					{
						id: locked.id,
						currentNonceHash: locked.nonceHash,
						refreshGeneration: locked.refreshGeneration,
						nextNonceHash,
						graceToken,
						ipAddress,
						userAgent,
						country,
						newCities: city ? [city] : [],
						newRegions: region ? [region] : [],
						evaluatedAt,
					},
					tx,
				)

				/** Compare And Swap miss - row not updated, likely a concurrent process changed it. */
				if (!updatedSession) return Option.none()

				/** Sign new tokens under the lock with the committed generation and clamped expiry. */
				const sessionExpiresAt = DateTime.fromDateUnsafe(updatedSession.expiresAt)

				const [access, newRefreshToken] = yield* Effect.all(
					[
						generateAccessToken({userId: locked.userId, sessionId: locked.id}),
						generateRefreshToken({
							exp: sessionExpiresAt,
							sessionId: locked.id,
							generation: updatedSession.refreshGeneration,
							nonce: nextNonce,
						}),
					],
					{concurrency: 'unbounded'},
				)

				return Option.some({
					userId: updatedSession.userId,
					newAccessToken: access.token,
					accessTokenExpiresAt: access.exp,
					newRefreshToken,
					sessionExpiresAt,
				})
			}),
		),
	)
})

/**
 * Notifies the account owner that a session was revoked for suspected reuse.
 * Best-effort: failures are logged and swallowed by the caller. The revocation
 * is already committed and the notification is an unimportant side effect.
 */
const notifyReuseReplay = Effect.fn('notifyReuseReplay')(function* ({
	userId,
	ipAddress,
	userAgent,
	country,
	city,
	region,
	timezone,
}: {
	userId: string
	ipAddress: string
	userAgent: string
	country: string
	city: string | null
	region: string | null
	timezone: string | null
}) {
	const [user] = yield* usersQueries.selectProfile({id: userId})

	if (!user) {
		yield* Effect.logWarning('Session revoked for reuse, but the user was not found', userId)

		return
	}

	const now = yield* DateTime.now

	const {send, appUrl} = yield* EmailService

	const {html, text, subject} = yield* Effect.tryPromise({
		try: () =>
			renderSessionEndedNotification({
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

	yield* send({to: user.email, subject, html, text})
})

/** Notifies the owner after a family revocation, then fails with the reuse verdict. */
const failReuseReplay = Effect.fn('failReuseReplay')(function* ({
	userId,
	ipAddress,
	userAgent,
	country,
	city,
	region,
	timezone,
}: {
	userId: string
	ipAddress: string
	userAgent: string
	country: string
	city: string | null
	region: string | null
	timezone: string | null
}) {
	/**
	 * Not a Fork to ensure that a worker isolate does not eject without attempting
	 * the notification. Instead use ignore with logging
	 */
	yield* notifyReuseReplay({
		userId,
		ipAddress,
		userAgent,
		country,
		city,
		region,
		timezone,
	}).pipe(
		Effect.ignore({log: true, message: 'Failed to notify the account owner of session reuse'}),
	)

	return yield* authTokenFailure({
		failureCause: 'REFRESH_TOKEN_REUSE',
		userId,
		/** Probably a token theft victim, don't penalize */
		message: SESSION_EXPIRED_MESSAGE,
	})
})

/**
 * Revokes session, used when a token more than 1 generation behind is presented
 *
 * Could be the legitimate owner of a refresh token after an attacker has used the token
 */
const revokeForReuse = Effect.fn('revokeForReuse')(function* ({
	session,
	ipAddress,
	userAgent,
	country,
	city,
	region,
	timezone,
}: {
	session: SessionRow
	ipAddress: string
	userAgent: string
	country: string
	city: string | null
	region: string | null
	timezone: string | null
}) {
	/**
	 * Revoke first. The conditional update (`revoked_at IS NULL`) returns the
	 * row only when it actually revoked, so the single atomic statement needs no
	 * transaction or lock. Rollback-safe Postgres failures abort the statement
	 * and are retried; connection drops are not, so a committed revoke is never
	 * re-applied. A row already revoked or archived by a concurrent writer is
	 * the ordinary stale-session path and does not alert the owner. Only an
	 * actual revocation sends the best-effort reuse notification.
	 */
	const [revoked] = yield* sessionsQueries.revoke({id: session.id}).pipe(retryRollbackSafeDb)

	if (!revoked)
		return yield* authTokenFailure({
			failureCause: 'SESSION_NOT_FOUND',
			meta: {sessionId: session.id},
			rateAllowance: Infinity,
			message: SESSION_EXPIRED_MESSAGE,
		})

	return yield* failReuseReplay({
		userId: session.userId,
		ipAddress,
		userAgent,
		country,
		city,
		region,
		timezone,
	})
})

/**
 * 1 generation behind token: validates the stored grace token and re-mints access/refresh
 * tokens at the current generation without rotating. Expired grace windows are treated as reuse.
 */
const replayFromGraceToken = Effect.fn('replayFromGraceToken')(function* ({
	session,
	nonce,
	ipAddress,
	userAgent,
	country,
	city,
	region,
	timezone,
}: {
	session: SessionRow
	nonce: string
	ipAddress: string
	userAgent: string
	country: string
	city: string | null
	region: string | null
	timezone: string | null
}) {
	const {id, userId, graceToken, graceExpiresAt, refreshGeneration} = session

	/** Should be impossible - generations past the initial session should always have grace data */
	if (graceToken === null || graceExpiresAt === null)
		return yield* new RefreshStateError({
			message: 'Grace replay failed: grace token is missing on the session row',
		})

	const graceTokenData = yield* extractRefreshGraceToken(graceToken).pipe(
		/**
		 * An HKDF failure is infrastructure, not a token verdict: fail it so the
		 * request degrades instead of clearing a live cookie pair. A grace key id
		 * missing from the map (`kid` header) is treated as a rotated-out secret; an unreadable token is
		 * config/corruption. Both are weight 0 and are treated as an invalid token
		 * (cookies clear, user can sign in again) instead of an infrastructure
		 * failure: an INTERNAL_ERROR here becomes a 503 that blocks every server fn,
		 * including sign-in, on every retry. A nonce mismatch stays charged.
		 */
		Effect.catchTag('JwtHandlerError', (error) => {
			const verdict = jwtFailureVerdict(error)

			return Effect.fail(
				verdict === 'hkdf'
					? hkdfFailure(error)
					: authTokenFailure({
							...GRACE_REPLAY_FAILURES[verdict],
							meta: {operation: error.operation},
							message: SESSION_EXPIRED_MESSAGE,
						}),
			)
		}),
	)

	if (graceTokenData.generation !== refreshGeneration)
		return yield* new RefreshStateError({
			message: 'Grace replay failed: grace token generation does not match the session',
		})

	/** The presented gen-1 token must carry the stored previous nonce. */
	if (!noncesMatch(graceTokenData.previousNonce, nonce))
		return yield* authTokenFailure({
			failureCause: 'WRONG_NONCE',
			rateAllowance: 4,
			message: SESSION_EXPIRED_MESSAGE,
		})

	const db = yield* DB

	const outcome = yield* retryTransientDb(
		db.transaction((tx) =>
			Effect.gen(function* () {
				/**
				 * Lock and revalidate the live row in the same transaction that
				 * signs: lock by id first, then read liveness and grace expiry
				 * from one statement snapshot after the wait.
				 */
				const {evaluatedAt} = yield* claimAndCaptureEvaluatedAt(
					tx,
					sessionsQueries.lockForUpdate({id}, tx),
				)

				const [locked] = yield* sessionsQueries.selectFromUnexpiredUnrevoked({id, evaluatedAt}, tx)

				if (!locked)
					return yield* authTokenFailure({
						failureCause: 'SESSION_NOT_FOUND',
						meta: {sessionId: id},
						rateAllowance: Infinity,
						message: SESSION_EXPIRED_MESSAGE,
					})

				/** A rotation advanced the row; reload and let resolveSession reclassify this generation. */
				if (locked.refreshGeneration !== refreshGeneration) return {status: 'stale'} as const

				/**
				 * The locked row must belong to the same user and still hold the exact
				 * grace slot validated above; otherwise fail as a dead session instead of signing.
				 */
				if (locked.userId !== userId || locked.graceToken !== graceToken)
					return yield* authTokenFailure({
						failureCause: 'SESSION_NOT_FOUND',
						meta: {sessionId: id},
						rateAllowance: Infinity,
						message: SESSION_EXPIRED_MESSAGE,
					})

				const lockedGraceExpiresAt = locked.graceExpiresAt

				if (lockedGraceExpiresAt === null)
					return yield* authTokenFailure({
						failureCause: 'SESSION_NOT_FOUND',
						meta: {sessionId: id},
						rateAllowance: Infinity,
						message: SESSION_EXPIRED_MESSAGE,
					})

				/**
				 * An authentic gen-1 token after the grace window is reuse: revoke the
				 * family under the same row lock and classify it after commit.
				 */
				if (!isLiveAt(lockedGraceExpiresAt, evaluatedAt)) {
					const [revoked] = yield* sessionsQueries.revoke({id}, tx)

					if (!revoked) return {status: 'stale'} as const

					return {status: 'reuse', userId: locked.userId} as const
				}

				const sessionExpiresAt = DateTime.fromDateUnsafe(locked.expiresAt)

				/**
				 * Sign while the lock is still held: a revocation or identity change
				 * either committed before the lock (caught above) or waits for this commit.
				 */
				const [access, newRefreshToken] = yield* Effect.all(
					[
						generateAccessToken({userId: locked.userId, sessionId: locked.id}),
						generateRefreshToken({
							exp: sessionExpiresAt,
							sessionId: locked.id,
							generation: locked.refreshGeneration,
							nonce: graceTokenData.nonce,
						}),
					],
					{concurrency: 'unbounded'},
				)

				return {
					status: 'replayed',
					value: Option.some({
						userId: locked.userId,
						newAccessToken: access.token,
						accessTokenExpiresAt: access.exp,
						newRefreshToken,
						sessionExpiresAt,
					}),
				} as const
			}),
		),
	)

	if (outcome.status === 'stale') return Option.none()

	if (outcome.status === 'reuse')
		return yield* failReuseReplay({
			userId: outcome.userId,
			ipAddress,
			userAgent,
			country,
			city,
			region,
			timezone,
		})

	return outcome.value
})

/**
 * Classifies the presented claims against one row.
 * Some = resolved (tokens). None = current-generation CAS missed, caller reloads and re-classifies.
 * Everything else (revoke, invalid, etc.) stays in the typed error channel.
 */
const classifySession = Effect.fn('classifySession')(function* ({
	rowData,
	tokenData: {generation, nonce},
	ipAddress,
	userAgent,
	country,
	city,
	region,
	timezone,
}: {
	rowData: SessionRow
	tokenData: RefreshTokenPayloadCustomClaims
	ipAddress: string
	userAgent: string
	country: string
	city: string | null
	region: string | null
	timezone: string | null
}) {
	/** Current generation - rotate and create fresh access/refresh tokens */
	if (generation === rowData.refreshGeneration)
		return yield* attemptRotation({nonce, rowData, ipAddress, userAgent, country, city, region})

	/** Single generation behind - use grace token to create access/refresh tokens */
	if (generation === rowData.refreshGeneration - 1)
		return yield* replayFromGraceToken({
			session: rowData,
			nonce,
			ipAddress,
			userAgent,
			country,
			city,
			region,
			timezone,
		})

	/**
	 * Several generations old: reuse. Revoke the family.
	 * Accepted caveat: a one-generation-behind grace retry that races another
	 * rotation becomes several generations old after reload and lands here; that
	 * fail-safe false alarm is accepted (the user signs in again).
	 */
	if (generation < rowData.refreshGeneration - 1)
		return yield* revokeForReuse({
			session: rowData,
			ipAddress,
			userAgent,
			country,
			city,
			region,
			timezone,
		})

	/** Future generation: invalid, not reuse. Do not revoke */
	return yield* authTokenFailure({
		failureCause: 'INVALID_REFRESH_GENERATION',
		rateAllowance: 4,
		message: SESSION_EXPIRED_MESSAGE,
	})
})

/** Reload-and-reclassify on Compare And Swap misses, bounded. */
const resolveSession = Effect.fn('resolveSession')(function* ({
	tokenData,
	ipAddress,
	userAgent,
	country,
	city,
	region,
	timezone,
	rowData,
	maxAttempts,
}: {
	tokenData: RefreshTokenPayloadCustomClaims
	ipAddress: string
	userAgent: string
	country: string
	city: string | null
	region: string | null
	timezone: string | null
	rowData: SessionRow
	maxAttempts: number
}) {
	let currentRow = rowData

	for (let attempts = 0; attempts < maxAttempts; attempts++) {
		const outcome = yield* classifySession({
			rowData: currentRow,
			tokenData,
			ipAddress,
			userAgent,
			country,
			city,
			region,
			timezone,
		})

		if (Option.isSome(outcome)) return outcome.value

		if (attempts + 1 < maxAttempts) currentRow = yield* getSessionRow(tokenData.sessionId)
	}

	return yield* new RefreshStateError({
		message: 'Refresh rotation CAS missed repeatedly: unexpected session state',
	})
})

const _refresh = Effect.fn('refresh')(function* ({
	token,
	ipAddress,
	userAgent,
	country,
	city,
	region,
	timezone,
}: {
	token: string
	ipAddress: string
	userAgent: string
	country: string
	city: string | null
	region: string | null
	timezone: string | null
}) {
	const resolved = yield* decodeRefreshSession({token})

	/**
	 * Expired and unknown-key-id refresh JWS log at weight 0; a known-key-id
	 * verification failure is charged as a failed credential presentation.
	 */
	if (resolved.status === 'invalid')
		return yield* authTokenFailure({
			...REFRESH_TOKEN_FAILURES[resolved.reason],
			meta: {operation: resolved.operation},
			message: SESSION_EXPIRED_MESSAGE,
		})

	/**
	 * The JWS verified but the row is gone, expired, or revoked: an ordinary
	 * stale session. Charge no ban weight; the missing row supplies no `userId`.
	 */
	if (resolved.status === 'missing')
		return yield* authTokenFailure({
			failureCause: 'SESSION_NOT_FOUND',
			meta: {sessionId: resolved.sessionId},
			rateAllowance: Infinity,
			message: SESSION_EXPIRED_MESSAGE,
		})

	const {generation, nonce, session} = resolved
	const tokenData: RefreshTokenPayloadCustomClaims = {generation, nonce, sessionId: session.id}

	/** Before processing, check the request network only; USER bans are product-action restrictions. */
	const currentBansAndExcessiveActivities = yield* checkCurrentBansAndExcessiveActivities({
		ipAddress,
	})

	/**
	 * If active bans or excessive activities are found
	 * log the activity as a rate limit failure and return a generic error.
	 * Use non-recognition copy: the pair is kept, so `SESSION_EXPIRED_MESSAGE`
	 * would let a recovery hook evict a session that may still be live
	 */
	if (currentBansAndExcessiveActivities.length)
		return yield* rateLimitFailure({
			message: formatBanCooldownMessage(currentBansAndExcessiveActivities),
			userId: session.userId,
		})

	return yield* resolveSession({
		tokenData,
		rowData: session,
		maxAttempts: 2,
		ipAddress,
		userAgent,
		country,
		city,
		region,
		timezone,
	}).pipe(
		// oxlint-disable-next-line effecttsgo/strict-effect-provide
		Effect.provide(HashingStub.layer(userHasherKey(session.userId))),
	)
})

/**
 * Verifies the refresh token signature, loads its session, applies
 * ban/rate-limit checks for the caller, then resolves the session to a new token pair.
 */
export const refresh = createOpsFn({fn: _refresh, label: 'AUTH_SESSIONS_REFRESH'})
