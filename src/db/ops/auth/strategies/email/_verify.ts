import {Effect} from 'effect'

import {claimAndCaptureEvaluatedAt} from '#/db/helpers/evaluated-at-fns.ts'
import {DB} from '#/db/index.ts'
import * as emailVerificationsQueries from '#/db/models/email-verifications/queries.ts'
import {retryRollbackSafeDb, retryTransientDb} from '#/db/ops/_retry.ts'
import {userHasherKey} from '#/db/ops/auth/_hasher-key.ts'
import {verifyTarget} from '#/db/ops/auth/_hashing.ts'
import {withPreAuthHashing} from '#/db/ops/auth/_pre-auth-hasher.ts'
import {opsFailure} from '#/db/ops/ops-error.ts'
import {HashingStub} from '#/db/ops/service-bindings.ts'

import {
	INVALID_PASSCODE_MESSAGE,
	TOO_MANY_PASSCODE_ATTEMPTS_MESSAGE,
	WRONG_PASSCODE_MESSAGE,
} from './_messages.ts'
import {PASSCODE_MAX_ATTEMPTS_PER_CODE} from './consts.ts'

/**
 * Verifies a passcode against the unexpired verification row.
 *
 * Runs outside any caller transaction, and reserves the attempt in the database before
 * hashing: a burst of concurrent guesses must not share one read of the row attempt counter and
 * reach the hash together. The row counter therefore survives every failure path, including a
 * crash between the reservation and the hash, which consumes the attempt. On success the row
 * data is returned for the caller to burn.
 *
 * An exhausted row stays in place until expiry or a resend replaces it: retiring it on a
 * guess races a correct verification that already reserved a slot and is still hashing,
 * which would make that correct submission fail when it tries to burn the missing row.
 */
export const verify = Effect.fn('emailVerify')(function* (
	input: {email: string; passcode: string; ipAddress: string} & (
		| {anonId: string; userId?: null; anonRegistered: boolean}
		| {anonId?: null; userId: string}
	),
) {
	const {email, passcode, anonId, userId, ipAddress} = input

	/**
	 * The activities `anonId` column is a FK to anons.id, and only registered anons
	 * have a row. Unregistered anon tokens must never populate the column.
	 */
	const entityIds =
		'anonRegistered' in input
			? {anonId: input.anonRegistered ? anonId : undefined, userId: null}
			: {anonId: null, userId}

	/** Select the unexpired verification row */
	const [verification] = yield* emailVerificationsQueries
		.selectFromUnexpiredByEmailAndEntityId(input)
		.pipe(retryTransientDb)

	if (!verification)
		return yield* opsFailure({
			...entityIds,
			failedCredential: email,
			failureCause: 'NOT_FOUND_OR_EXPIRED',
			rateAllowance: 6,
			message: INVALID_PASSCODE_MESSAGE,
		})

	const {id, attempts, passcodeHash} = verification

	/** Check if already at max attempts */
	if (attempts >= PASSCODE_MAX_ATTEMPTS_PER_CODE) {
		/**
		 * Refuse before hashing; the exhausted row stays active until expiry or a
		 * resend replaces it, so a correct verification already in flight can still
		 * burn it. The new code gets a fresh per-code counter, not a fresh
		 * cross-code budget: this failure carries ban weight and, for an
		 * unauthenticated presentation, the attempt already counted against the auth
		 * attempt allowance before the hash.
		 */
		return yield* opsFailure({
			...entityIds,
			failedCredential: email,
			failureCause: 'MAX_ATTEMPTS',
			meta: {id},
			rateAllowance: 4,
			message: TOO_MANY_PASSCODE_ATTEMPTS_MESSAGE,
		})
	}

	/**
	 * Reserve the attempt before hashing. Lock the row first with a
	 * predicate-free read, then run the guarded increment so its expiry,
	 * generation, entity, and attempt checks evaluate after any lock wait.
	 * Concurrent guesses serialize on the row instead of all reading the same
	 * count and reaching the hash. A crash between this statement and the hash
	 * consumes the reserved attempt (fail-closed).
	 */
	const db = yield* DB

	const [incrementedRow] = yield* db
		.transaction((tx) =>
			Effect.gen(function* () {
				const {
					claimed: [locked],
					evaluatedAt,
				} = yield* claimAndCaptureEvaluatedAt(tx, emailVerificationsQueries.lockForUpdate({id}, tx))

				if (!locked) return []

				return yield* emailVerificationsQueries.incrementAttempts(
					{
						...input,
						id,
						passcodeHash,
						maxAttempts: PASSCODE_MAX_ATTEMPTS_PER_CODE,
						evaluatedAt,
					},
					tx,
				)
			}),
		)
		.pipe(retryRollbackSafeDb)

	if (!incrementedRow)
		/**
		 * The reservation was refused: the row was exhausted, burned, rotated, or expired
		 * between the select and the update. No attempt was reserved, so nothing is hashed
		 */
		return yield* opsFailure({
			...entityIds,
			failedCredential: email,
			failureCause: 'RESERVATION_REFUSED',
			meta: {id},
			rateAllowance: 4,
			message: INVALID_PASSCODE_MESSAGE,
		})

	return yield* Effect.gen(function* () {
		/** Compare the passcode with the hash read by the select; the reservation above already counts this attempt */
		const isValid = yield* userId
			? verifyTarget(passcodeHash, passcode).pipe(
					// oxlint-disable-next-line effecttsgo/strict-effect-provide
					Effect.provide(HashingStub.layer(userHasherKey(userId))),
				)
			: verifyTarget(passcodeHash, passcode).pipe(withPreAuthHashing(ipAddress))

		if (!isValid) {
			/**
			 * The cap applies only to a mismatch: a correct submission succeeds even
			 * when its reservation consumed the last allowed attempt. A mismatch leaves
			 * the exhausted row active for expiry/resend rather than retiring it,
			 * because a concurrent correct verification may still be holding it.
			 */
			if (incrementedRow.attempts >= PASSCODE_MAX_ATTEMPTS_PER_CODE) {
				return yield* opsFailure({
					...entityIds,
					failedCredential: email,
					failureCause: 'MAX_ATTEMPTS',
					meta: {id},
					rateAllowance: 4,
					message: TOO_MANY_PASSCODE_ATTEMPTS_MESSAGE,
				})
			}

			return yield* opsFailure({
				...entityIds,
				failedCredential: email,
				failureCause: 'WRONG_CODE',
				meta: {id},
				rateAllowance: 12,
				message: WRONG_PASSCODE_MESSAGE,
			})
		}

		return {id, passcodeHash}
	})
})
