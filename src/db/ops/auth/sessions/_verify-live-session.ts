import {Effect} from 'effect'

import {claimAndCaptureEvaluatedAt} from '#/db/helpers/evaluated-at-fns.ts'
import type {Tx} from '#/db/helpers/types.ts'
import * as sessionsQueries from '#/db/models/sessions/queries.ts'
import {REFRESH_FAILURE_CAUSES} from '#/db/ops/auth/tokens/refresh-token-policies.ts'
import {deadSessionFailure} from '#/db/ops/auth/tokens/token-error.ts'
import {SESSION_EXPIRED_MESSAGE} from '#/isomorphic/auth-messages.ts'

import {decodeRefreshSession} from './_refresh-session.ts'

/**
 * Reject an authenticated action whose refresh-token session is no longer live.
 *
 * The access token proves userId + sudo, but it remains valid for up to 15
 * minutes after `signOutAll` archives the session row. Any action that mutates
 * account state, sends account email, or mints a replacement token calls this
 * before acting; `signOutAll` does the equivalent check alongside its nonce
 * work. The refresh token is signed and carries the sessionId; `verifyAuth`
 * pairs it with the access token without reading the row, so this plain PK
 * lookup is what proves the session is still live. `decodeRefreshSession`
 * verifies the refresh JWS signature itself; only the nonce check is skipped:
 * this proves liveness and user binding, and no path here rotates the session.
 */
export const verifyLiveSession = Effect.fn('verifyLiveSession')(function* ({
	refreshToken,
	userId,
}: {
	refreshToken: string
	userId: string
}) {
	const resolved = yield* decodeRefreshSession({token: refreshToken})

	/**
	 * An unusable refresh JWS is not evidence of abuse: it may be expired, from a
	 * rotated key ring, or corrupted, and the access token already proves who is
	 * asking. Attribute it to the user, but charge no ban weight: the action is
	 * rejected either way, and three retries must not ban the account over a
	 * cookie that cannot be used (same rule as the unreadable grace token in the
	 * refresh op).
	 */
	if (resolved.status === 'invalid')
		return yield* deadSessionFailure({
			failureCause: REFRESH_FAILURE_CAUSES[resolved.reason],
			userId,
			meta: {operation: resolved.operation},
			rateAllowance: Infinity,
			message: SESSION_EXPIRED_MESSAGE,
		})

	/**
	 * `userId` is already known from the access token: keep the activity
	 * attributed, but charge no ban weight. A device lands here by using the
	 * product after a remote sign-out-all or a password change on another
	 * device; the mutation is rejected either way, and three retries must not
	 * charge ban weight.
	 */
	if (resolved.status === 'missing')
		return yield* deadSessionFailure({
			failureCause: 'SESSION_NOT_FOUND',
			userId,
			meta: {sessionId: resolved.sessionId},
			rateAllowance: Infinity,
			message: SESSION_EXPIRED_MESSAGE,
		})

	const {session} = resolved

	/**
	 * A session owned by another user cannot vouch for this access token's
	 * session, so the pair is mixed or corrupted and the action fails closed.
	 * Charge no ban weight: the mismatch authorizes nothing, and the access-token
	 * user is not the party who supplied the foreign cookie — cookie tossing from
	 * a sibling host produces the same state, so a cookie they cannot control
	 * must not ban their account.
	 */
	if (session.userId !== userId)
		return yield* deadSessionFailure({
			failureCause: 'SESSION_USER_MISMATCH',
			userId,
			meta: {sessionId: session.id},
			rateAllowance: Infinity,
			message: SESSION_EXPIRED_MESSAGE,
		})

	return session
})

/**
 * Locks the already-authorized session row inside the caller's mutation
 * transaction and rechecks that it is still live for the user. A concurrent
 * sign-out (or reuse revocation) that commits after the entry-time
 * {@link verifyLiveSession} call makes this check fail, so the mutation cannot
 * commit — or reissue a session — on behalf of a dead session.
 */
export const assertLiveSessionForUpdate = Effect.fn('assertLiveSessionForUpdate')(function* ({
	sessionId,
	userId,
	tx,
}: {
	sessionId: string
	userId: string
	tx: Tx
}) {
	/** Lock first, then read liveness from one statement snapshot after no further lock wait. */
	const {evaluatedAt} = yield* claimAndCaptureEvaluatedAt(
		tx,
		sessionsQueries.lockForUpdate({id: sessionId}, tx),
	)

	const [session] = yield* sessionsQueries.selectFromUnexpiredUnrevoked(
		{id: sessionId, evaluatedAt},
		tx,
	)

	if (!session)
		return yield* deadSessionFailure({
			failureCause: 'SESSION_NOT_FOUND',
			userId,
			meta: {sessionId},
			rateAllowance: Infinity,
			message: SESSION_EXPIRED_MESSAGE,
		})

	if (session.userId !== userId)
		return yield* deadSessionFailure({
			failureCause: 'SESSION_USER_MISMATCH',
			userId,
			meta: {sessionId},
			rateAllowance: Infinity,
			message: SESSION_EXPIRED_MESSAGE,
		})

	return session
})
