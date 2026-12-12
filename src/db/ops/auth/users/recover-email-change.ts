import {Effect} from 'effect'

import {DB} from '#/db/index.ts'
import * as recoveriesCascades from '#/db/models/email-change-recoveries/cascades.ts'
import * as recoveriesQueries from '#/db/models/email-change-recoveries/queries.ts'
import * as sessionsCascades from '#/db/models/sessions/cascades.ts'
import * as usersQueries from '#/db/models/users/queries.ts'
import {createOpsFn} from '#/db/ops/_create-ops-fn.ts'
import {checkCurrentBansAndExcessiveActivities} from '#/db/ops/_current-bans-and-excessive-activities.ts'
import {extractPgError} from '#/db/ops/_extract-pg-error.ts'
import {retryTransientOrArchiveRace} from '#/db/ops/_retry.ts'
import {authAttemptAllowanceFailure} from '#/db/ops/auth-attempt-allowance-error.ts'
import {enforceAuthAttemptAllowance} from '#/db/ops/auth/_attempt-allowance.ts'
import {formatBanRetryWait} from '#/db/ops/auth/_ban-retry-wait.ts'
import {verifyTarget} from '#/db/ops/auth/_hashing.ts'
import {retireUserPasscodes} from '#/db/ops/auth/_retire-user-passcodes.ts'
import {AUTH_ATTEMPT_ALLOWANCE_EXHAUSTED_MESSAGE} from '#/db/ops/auth/messages.ts'
import type {AnonTokenPayloadCustomClaims} from '#/db/ops/auth/tokens/_anon-token.ts'
import {opsFailure, type OpsFailureFields} from '#/db/ops/ops-error.ts'
import {rateLimitFailure} from '#/db/ops/rate-limit-error.ts'
import {HashingStub} from '#/db/ops/service-bindings.ts'
import {EmailChangeRecoveryCredentials} from '#/isomorphic/validations/auth.ts'

import {sendEmailChangeConfirmation} from './_email-change-notifications.ts'
import {retireExpiredRecoveryAnchors, verifyDummyRecoveryCode} from './_email-change-recovery.ts'
import {RECOVERY_GENERIC_FAILURE_MESSAGE} from './_messages.ts'

/**
 * The email address before the first forward change, verified by the 8-digit
 * code sent to it. Wrong guesses are audited and counted, but they never retire
 * the anchor: an attacker who knows the address must not be able to deny
 * recovery. The auth attempt allowance and failure-weighted bans are the
 * durable bound.
 *
 * A successful revert also clears any password, because whoever made the
 * change may know it; the owner returns through a passcode and sets a new one.
 */
const _recoverEmailChange = Effect.fn('recoverEmailChange')(function* ({
	input: {email, code},
	ipAddress,
	userAgent,
	country,
	city,
	region,
	timezone,
	anonTokenPayload,
}: {
	input: (typeof EmailChangeRecoveryCredentials)['Type']
	ipAddress: string
	userAgent: string
	country: string
	city: string | null
	region: string | null
	timezone: string | null
	anonTokenPayload: AnonTokenPayloadCustomClaims
}) {
	const registeredAnonId = anonTokenPayload.registered ? anonTokenPayload.id : undefined

	const currentBansAndExcessiveActivities = yield* checkCurrentBansAndExcessiveActivities({
		ipAddress,
		anonId: registeredAnonId,
		failedCredential: email,
	})

	if (currentBansAndExcessiveActivities.length)
		return yield* rateLimitFailure({
			message: formatBanRetryWait(currentBansAndExcessiveActivities),
			/** Denial payload omits failedCredential, so weight routes to IP scope; meta keeps the email for audit */
			meta: {credential: email},
			anonId: registeredAnonId,
		})

	const {allowed} = yield* enforceAuthAttemptAllowance({
		ipAddress,
		email,
		/** No known-network escape: a lost address is exactly when recovery runs from an unfamiliar network */
		user: undefined,
	})

	if (!allowed)
		return yield* authAttemptAllowanceFailure({
			message: AUTH_ATTEMPT_ALLOWANCE_EXHAUSTED_MESSAGE,
			/** Allowance-exhausted denials carry weight 0; meta keeps the email for audit only */
			meta: {credential: email},
			anonId: registeredAnonId,
		})

	/**
	 * One message and weight for every verification failure. The address is
	 * attacker-controlled, so the credential scope is charged only after a real
	 * hash would have run.
	 */
	const failure = (
		fields: Omit<OpsFailureFields, 'message' | 'failedCredential' | 'rateAllowance'> & {
			rateAllowance?: number
		},
	) => {
		const {rateAllowance = 12, ...activity} = fields

		return opsFailure({
			...activity,
			anonId: registeredAnonId,
			failedCredential: email,
			rateAllowance,
			message: RECOVERY_GENERIC_FAILURE_MESSAGE,
		})
	}

	const anchors = yield* recoveriesQueries.selectByAnchorEmail({anchorEmail: email})
	const activeAnchors = anchors.filter((anchor) => anchor.isWindowActive)
	const hasExpiredAnchors = anchors.length !== activeAnchors.length
	const [anchor] = activeAnchors

	if (activeAnchors.length !== 1 || !anchor) {
		yield* verifyDummyRecoveryCode(code, anonTokenPayload.id)

		if (hasExpiredAnchors) yield* retireExpiredRecoveryAnchors(email)

		return yield* failure({
			failureCause: activeAnchors.length > 1 ? 'ANCHOR_AMBIGUOUS' : 'ANCHOR_NOT_FOUND',
			meta: {candidateAnchors: activeAnchors.length},
		})
	}

	if (!anchor.isCodeActive) {
		yield* verifyDummyRecoveryCode(code, anchor.userId)

		if (hasExpiredAnchors) yield* retireExpiredRecoveryAnchors(email)

		return yield* failure({
			failureCause: 'CODE_EXPIRED',
			/** Audit-only attribution: charging the USER scope would let guesses ban the account’s refresh */
			meta: {anchorId: anchor.id, userId: anchor.userId},
		})
	}

	/**
	 * Reserve the attempt before hashing. The update is the concurrency gate:
	 * Postgres evaluates its guards against the current row, so concurrent
	 * guesses each consume a slot instead of sharing one read. There is no max:
	 * the anchor stays recoverable through the window.
	 */
	const [reservation] = yield* recoveriesQueries.incrementAttempts({
		id: anchor.id,
		codeHash: anchor.codeHash,
	})

	if (!reservation) {
		yield* verifyDummyRecoveryCode(code, anchor.userId)

		if (hasExpiredAnchors) yield* retireExpiredRecoveryAnchors(email)

		return yield* failure({
			failureCause: 'RESERVATION_REFUSED',
			/** Audit-only attribution: charging the USER scope would let guesses ban the account’s refresh */
			meta: {anchorId: anchor.id, userId: anchor.userId},
		})
	}

	const isValid = yield* verifyTarget(anchor.codeHash, code).pipe(
		// oxlint-disable-next-line effecttsgo/strict-effect-provide
		Effect.provide(HashingStub.layer(anchor.userId)),
	)

	if (!isValid) {
		if (hasExpiredAnchors) yield* retireExpiredRecoveryAnchors(email)

		return yield* failure({
			failureCause: 'WRONG_RECOVERY_CODE',
			/** Audit-only attribution: charging the USER scope would let guesses ban the account’s refresh */
			meta: {anchorId: anchor.id, userId: anchor.userId},
		})
	}

	if (hasExpiredAnchors) yield* retireExpiredRecoveryAnchors(email)

	const db = yield* DB

	const result = yield* retryTransientOrArchiveRace(
		db.transaction((tx) =>
			Effect.gen(function* () {
				const [user] = yield* usersQueries.selectForUpdate({id: anchor.userId}, tx)

				if (!user)
					return yield* opsFailure({
						failureCause: 'USER_NOT_FOUND',
						/** meta, not the userId column: the referenced user no longer exists */
						meta: {userId: anchor.userId},
						rateAllowance: Infinity,
						message: RECOVERY_GENERIC_FAILURE_MESSAGE,
					})

				const passwordRemoved = user.passwordHash !== null

				/**
				 * Re-read the verified generation under the anchor row lock. A
				 * concurrent resend that rotated the code or a change that archived
				 * the anchor wins; the caller sees the one generic failure.
				 */
				const [lockedAnchor] = yield* recoveriesQueries.selectFromUnexpiredWithCodeForUpdate(
					{id: anchor.id, codeHash: anchor.codeHash},
					tx,
				)

				if (
					!lockedAnchor ||
					lockedAnchor.userId !== user.id ||
					lockedAnchor.anchorEmail.toLowerCase() !== email.toLowerCase()
				)
					return yield* opsFailure({
						failureCause: 'ANCHOR_NOT_FOUND',
						userId: user.id,
						meta: {anchorId: anchor.id},
						rateAllowance: Infinity,
						message: RECOVERY_GENERIC_FAILURE_MESSAGE,
					})

				/**
				 * The lower(email) unique index is the authoritative taken check.
				 * Reading the holder first keeps the ordinary case on the friendly
				 * failure path; the update’s unique violation is the race backstop.
				 */
				const [holder] = yield* usersQueries.selectByEmail({email: lockedAnchor.anchorEmail}, tx)

				if (holder && holder.id !== user.id)
					return yield* opsFailure({
						failureCause: 'ANCHOR_EMAIL_TAKEN',
						userId: user.id,
						meta: {credential: lockedAnchor.anchorEmail},
						rateAllowance: Infinity,
						message: RECOVERY_GENERIC_FAILURE_MESSAGE,
					})

				const [updated] = yield* usersQueries
					.updateEmail({id: user.id, email: lockedAnchor.anchorEmail}, tx)
					.pipe(
						Effect.catchTag('EffectDrizzleQueryError', (drizzleError) => {
							if (extractPgError(drizzleError) === 'UniqueViolation')
								return Effect.succeed([] as const)

							return Effect.fail(drizzleError)
						}),
					)

				if (!updated)
					return yield* opsFailure({
						failureCause: 'ANCHOR_EMAIL_TAKEN',
						userId: user.id,
						meta: {credential: lockedAnchor.anchorEmail},
						rateAllowance: Infinity,
						message: RECOVERY_GENERIC_FAILURE_MESSAGE,
					})

				/**
				 * Clear the password before changing the generation: whoever made the
				 * email change needed sudo, so they may know it. The owner signs in
				 * with a passcode and sets a new one.
				 */
				if (passwordRemoved) {
					const [cleared] = yield* usersQueries.clearPasswordHash({id: user.id}, tx)

					if (!cleared) return yield* Effect.die(new Error('Problem clearing the user password'))
				}

				/**
				 * Restoring the address is an identity change: bump the generation so a
				 * sign-in that verified before this commit cannot insert a session,
				 * archive every existing Session, and retire every outstanding
				 * passcode for either address.
				 */
				const [generation] = yield* usersQueries.incrementSessionGeneration({id: user.id}, tx)

				if (!generation)
					return yield* Effect.die(new Error('Problem incrementing session generation'))

				yield* sessionsCascades
					.archiveByUser({userId: user.id}, {tx})
					.pipe(Effect.catchTag('ArchiveNotFoundError', () => Effect.void))

				yield* retireUserPasscodes(
					{userId: user.id, emails: [user.email, lockedAnchor.anchorEmail]},
					{tx},
				)

				yield* recoveriesCascades.archive({id: lockedAnchor.id}, {tx})

				return {
					restoredEmail: updated.email,
					removedEmail: user.email,
					occurredAt: updated.updatedAt,
					userId: user.id,
					passwordRemoved,
				}
			}),
		),
	)

	const notificationContext = {
		occurredAt: result.occurredAt,
		ipAddress,
		userAgent,
		country,
		city,
		region,
		timezone,
	}

	/** A revert never arms another code; only the removed address gets a notice. */
	if (result.removedEmail.toLowerCase() !== result.restoredEmail.toLowerCase())
		yield* sendEmailChangeConfirmation({to: result.removedEmail, ...notificationContext}).pipe(
			Effect.ignore({log: true, message: 'Failed to dispatch the email change confirmation'}),
		)

	return {
		ok: true as const,
		logging: {
			anonId: registeredAnonId,
			userId: result.userId,
			meta: {passwordRemoved: result.passwordRemoved},
		},
		passwordRemoved: result.passwordRemoved,
	}
})

export const recoverEmailChange = createOpsFn({
	fn: _recoverEmailChange,
	label: 'AUTH_USERS_RECOVER_EMAIL_CHANGE',
})
