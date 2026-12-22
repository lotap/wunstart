import {Effect} from 'effect'

import {claimAndCaptureEvaluatedAt} from '#/db/helpers/evaluated-at-fns.ts'
import {DB} from '#/db/index.ts'
import {archiveByUser} from '#/db/models/sessions/cascades.ts'
import * as sessionsQueries from '#/db/models/sessions/queries.ts'
import * as usersQueries from '#/db/models/users/queries.ts'
import {createOpsFn} from '#/db/ops/_create-ops-fn.ts'
import {retryTransientOrArchiveRace} from '#/db/ops/_retry.ts'
import {retireUserPasscodes} from '#/db/ops/auth/_retire-user-passcodes.ts'
import {generateAnonToken} from '#/db/ops/auth/tokens/_anon-token.ts'
import {verifyRefreshNonce} from '#/db/ops/auth/tokens/_verify-refresh-nonce.ts'
import {
	REFRESH_FAILURE_CAUSES,
	REFRESH_NONCE_CHECK_CAUSES,
} from '#/db/ops/auth/tokens/refresh-token-policies.ts'
import {opsFailure} from '#/db/ops/ops-error.ts'
import {SIGN_OUT_ALL_FAILED_MESSAGE} from '#/isomorphic/auth-messages.ts'

import {decodeRefreshSession} from './_refresh-session.ts'

/**
 * Remove all sessions for a user based on the given refresh token. Used to sign-out on all devices.
 *
 * Verifies that the caller holds a live, unrevoked session for the authenticated user
 * first, so an already-evicted session still holding an unexpired 15-minute access
 * token cannot repeatedly invoke `signOutAll` in a watcher loop as the account owner
 * signs back in. The user binding also fails closed on mixed cookies: the refresh
 * token must belong to the user the access token proved. The transaction locks the
 * User row and re-reads the caller’s live session before committing, so an eviction
 * that lands after the pre-check fails instead of archiving the owner’s new sessions.
 */
const _signOutAll = Effect.fn('signOutAll')(function* ({
	token,
	userId,
	ipAddress,
	userAgent,
	country,
	city,
	region,
}: {
	token: string
	userId: string
	ipAddress: string
	userAgent: string
	country: string
	city: string | null
	region: string | null
}) {
	const resolved = yield* decodeRefreshSession({token})

	/**
	 * An unusable refresh JWS is not evidence of abuse: it may be expired, from a
	 * rotated key ring, or corrupted, and the access token already proved who is
	 * asking. Attribute it to the user, but charge no ban weight — a few retries
	 * must not ban the caller’s IP over a token that cannot be used.
	 */
	if (resolved.status === 'invalid')
		return yield* opsFailure({
			failureCause: REFRESH_FAILURE_CAUSES[resolved.reason],
			userId,
			meta: {operation: resolved.operation},
			rateAllowance: Infinity,
			message: SIGN_OUT_ALL_FAILED_MESSAGE,
		})

	/**
	 * Revoked/expired is a terminal state a user reaches by signing out
	 * elsewhere, not an attack signal. Surface the failure, but charge no
	 * ban weight: a few stale devices behind one IP must not lock it out.
	 * The access token already proved `userId`, so keep that attribution;
	 * the liveness check alone stops the post-eviction watcher loop.
	 */
	if (resolved.status === 'missing')
		return yield* opsFailure({
			failureCause: 'SESSION_NOT_FOUND',
			userId,
			meta: {sessionId: resolved.sessionId},
			rateAllowance: Infinity,
			message: SIGN_OUT_ALL_FAILED_MESSAGE,
		})

	const {generation, nonce, session} = resolved

	const {userId: sessionUserId} = session

	/**
	 * The access token proved `userId`; bind the refresh session to it so mixed
	 * cookies fail closed instead of archiving another user’s sessions. Compare
	 * before the nonce check: a mismatched token does not need a hasher round-trip.
	 * Charge no ban weight: the mismatch authorizes nothing, and the access-token
	 * user is not the party who supplied the foreign cookie — cookie tossing from
	 * a sibling host produces the same state, so it must not ban their account.
	 */
	if (sessionUserId !== userId)
		return yield* opsFailure({
			failureCause: 'SESSION_USER_MISMATCH',
			userId,
			meta: {sessionId: session.id},
			rateAllowance: Infinity,
			message: SIGN_OUT_ALL_FAILED_MESSAGE,
		})

	const nonceCheck = yield* verifyRefreshNonce({session, generation, nonce})

	if (nonceCheck !== 'match')
		return yield* opsFailure({
			failureCause: REFRESH_NONCE_CHECK_CAUSES[nonceCheck],
			/**
			 * A nonce check failure cannot archive anything: the access token already
			 * bound the caller to this user, and the stale generation is reachable
			 * from ordinary rotation or theft. Keep the strict error, but charge no
			 * ban weight — this action exists to recover from theft.
			 */
			rateAllowance: Infinity,
			userId,
			message: SIGN_OUT_ALL_FAILED_MESSAGE,
		})

	/**
	 * Bump the auth generation, archive all of the user's sessions, and
	 * retire every outstanding email passcode in one transaction. The bump
	 * rejects a sign-in that verified before this point but has not inserted its
	 * session yet; archiving handles every session that already existed, and the
	 * passcode sweep kills user-keyed codes plus anon-keyed sign-in codes for the
	 * user's email. A concurrent sign-out may have archived some rows, which is an
	 * expected no-op here
	 */
	const db = yield* DB

	yield* retryTransientOrArchiveRace(
		db.transaction((tx) =>
			Effect.gen(function* () {
				/**
				 * Lock the User row first, then revalidate the caller’s session under
				 * the same lock. A revocation or eviction that committed after the
				 * pre-checks fails here instead of archiving the owner’s new sessions,
				 * and the locked User supplies the email sweep after any concurrent
				 * address change has serialized.
				 */
				const {claimed: lockedUser, evaluatedAt} = yield* claimAndCaptureEvaluatedAt(
					tx,
					Effect.gen(function* () {
						const [user] = yield* usersQueries.selectIdentityForUpdate({id: userId}, tx)

						yield* sessionsQueries.lockForUpdate({id: session.id}, tx)

						return user
					}),
				)

				const [lockedSession] = yield* sessionsQueries.selectFromUnexpiredUnrevoked(
					{id: session.id, evaluatedAt},
					tx,
				)

				if (!lockedUser || !lockedSession || lockedSession.userId !== userId)
					return yield* opsFailure({
						failureCause: 'SESSION_NOT_FOUND',
						userId,
						meta: {sessionId: session.id},
						rateAllowance: Infinity,
						message: SIGN_OUT_ALL_FAILED_MESSAGE,
					})

				yield* usersQueries.incrementAuthGeneration({id: userId}, tx)

				yield* archiveByUser({userId}, {tx}).pipe(
					Effect.catchTag('ArchiveNotFoundError', () => Effect.void),
				)

				yield* retireUserPasscodes({userId, emails: [lockedUser.email]}, {tx})
			}),
		),
	)

	/** Create a new anon token */
	const anonToken = yield* generateAnonToken({
		ipAddresses: [ipAddress],
		userAgents: [userAgent],
		countries: [country],
		cities: city ? [city] : [],
		regions: region ? [region] : [],
	})

	return {anonToken, logging: {userId: sessionUserId}}
})

export const signOutAll = createOpsFn({
	fn: _signOutAll,
	label: 'AUTH_SESSIONS_SIGN_OUT_ALL',
})
