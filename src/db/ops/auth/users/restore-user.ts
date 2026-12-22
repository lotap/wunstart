import {EffectDrizzleQueryError} from 'drizzle-orm/effect-core'
import {DateTime, Effect, Schema} from 'effect'

import {DB} from '#/db/index.ts'
import * as emailChangeRecoveriesQueries from '#/db/models/email-change-recoveries/queries.ts'
import * as restoreGrantsQueries from '#/db/models/user-restore-grants/queries.ts'
import * as usersCascades from '#/db/models/users/cascades.ts'
import * as usersQueries from '#/db/models/users/queries.ts'
import {emailLowerUniqueIndex} from '#/db/models/users/schemas.ts'
import {createOpsFn} from '#/db/ops/_create-ops-fn.ts'
import {extractPgConstraint} from '#/db/ops/_extract-pg-error.ts'
import {retryTransientOrArchiveRace} from '#/db/ops/_retry.ts'
import {userHasherKey} from '#/db/ops/auth/_hasher-key.ts'
import {verifyTarget} from '#/db/ops/auth/_hashing.ts'
import {withPreAuthHashing} from '#/db/ops/auth/_pre-auth-hasher.ts'
import {recordTrustedSource} from '#/db/ops/auth/_trusted-sources.ts'
import {retireAnon} from '#/db/ops/auth/anons/_retire-anon.ts'
import {SUDO_EXPIRATION_WINDOW} from '#/db/ops/auth/consts.ts'
import {createSession} from '#/db/ops/auth/sessions/_create-session.ts'
import {generateAccessToken} from '#/db/ops/auth/tokens/_access-token.ts'
import type {AnonTokenPayloadCustomClaims} from '#/db/ops/auth/tokens/_anon-token.ts'
import {generateNonce} from '#/db/ops/auth/tokens/_refresh-token.ts'
import {createOpsFailure, opsFailure} from '#/db/ops/ops-error.ts'
import {HashingStub} from '#/db/ops/service-bindings.ts'
import type {RestoreUserCredentials} from '#/isomorphic/validations/auth.ts'

import {sendEmailChangeRecoveryCode} from './_email-change-notifications.ts'
import {verifyDummyRecoveryCode} from './_email-change-recovery.ts'
import {
	RESTORE_ADDRESS_TAKEN_MESSAGE,
	RESTORE_ALREADY_RESTORED_MESSAGE,
	RESTORE_CODE_EXPIRED_MESSAGE,
	RESTORE_CODE_INVALID_MESSAGE,
	RESTORE_GRANT_EXPIRED_MESSAGE,
	RESTORE_GRANT_INVALID_MESSAGE,
} from './_messages.ts'
import {checkRestoreUserAccess} from './_restore-user-access.ts'
import {generateRestoreCode} from './_restore-user-code.ts'
import {RestoreAlreadyCompletedError, RestoreGrantExpiredError} from './restore-user-errors.ts'

/**
 * Restores a removed User from a grant id and code. A valid CURRENT restore
 * re-arms the live anchor. The restore, session creation, and Anon retirement
 * commit together, so a session failure rolls the restore back; USER bans are
 * product-action restrictions and never withhold the session. Only the anchor
 * notice is sent afterward.
 */
const _restoreUser = Effect.fn('restoreUser')(function* ({
	input: {grantId, code},
	ipAddress,
	userAgent,
	country,
	city,
	region,
	timezone,
	anonTokenPayload,
}: {
	input: (typeof RestoreUserCredentials)['Type']
	ipAddress: string
	userAgent: string
	country: string
	city: string | null
	region: string | null
	timezone: string | null
	anonTokenPayload: AnonTokenPayloadCustomClaims
}) {
	const registeredAnonId = anonTokenPayload.registered ? anonTokenPayload.id : undefined

	const [grant] = yield* restoreGrantsQueries.select({id: grantId})

	yield* checkRestoreUserAccess({
		ipAddress,
		anonId: registeredAnonId,
		grantEmail: grant?.email,
	})

	if (!grant) {
		yield* verifyDummyRecoveryCode(code, ipAddress)

		return yield* opsFailure({
			failureCause: 'RESTORE_GRANT_NOT_FOUND',
			anonId: registeredAnonId,
			rateAllowance: Infinity,
			meta: {grantId},
			message: RESTORE_GRANT_INVALID_MESSAGE,
		})
	}

	if (grant.restoredAt !== null)
		return yield* createOpsFailure(RestoreAlreadyCompletedError)({
			failureCause: 'RESTORE_GRANT_ALREADY_COMPLETED',
			anonId: registeredAnonId,
			rateAllowance: Infinity,
			meta: {grantId: grant.id},
			message: RESTORE_ALREADY_RESTORED_MESSAGE,
		})

	if (!grant.isWindowActive) {
		yield* verifyDummyRecoveryCode(code, ipAddress)

		return yield* createOpsFailure(RestoreGrantExpiredError)({
			failureCause: 'RESTORE_GRANT_EXPIRED',
			anonId: registeredAnonId,
			rateAllowance: Infinity,
			meta: {grantId: grant.id},
			message: RESTORE_GRANT_EXPIRED_MESSAGE,
		})
	}

	if (!grant.isCodeActive) {
		yield* verifyDummyRecoveryCode(code, ipAddress)

		return yield* opsFailure({
			failureCause: 'RESTORE_GRANT_CODE_EXPIRED',
			anonId: registeredAnonId,
			rateAllowance: Infinity,
			meta: {grantId: grant.id},
			message: RESTORE_CODE_EXPIRED_MESSAGE,
		})
	}

	const isValid = yield* verifyTarget(grant.codeHash, code).pipe(withPreAuthHashing(ipAddress))

	if (!isValid)
		return yield* opsFailure({
			failureCause: 'WRONG_RESTORE_CODE',
			/** Charges IP and credential, never the restored User */
			failedCredential: grant.email,
			anonId: registeredAnonId,
			rateAllowance: 12,
			meta: {grantId: grant.id},
			message: RESTORE_CODE_INVALID_MESSAGE,
		})

	/** CURRENT re-arms the live anchor; hash outside the transaction. */
	let anchorCode: {code: string; codeHash: string} | null = null
	let anchorToRearmEmail: string | null = null

	if (grant.kind === 'CURRENT') {
		const [anchor] = yield* emailChangeRecoveriesQueries.archiveSelectLiveByUsersArchiveId({
			usersArchiveId: grant.usersArchiveId,
		})

		if (anchor) {
			anchorToRearmEmail = anchor.anchorEmail
			anchorCode = yield* generateRestoreCode().pipe(withPreAuthHashing(ipAddress))
		}
	}

	const [archived] = yield* usersQueries.archiveSelectByArchiveId({
		archiveId: grant.usersArchiveId,
	})

	// should be unreachable: a grant's usersArchiveId FK guarantees the archive row
	if (!archived) return yield* Effect.die(new Error('Problem restoring the removed user'))

	/**
	 * The nonce hash is Argon2 work, so it runs before the restore transaction;
	 * hashing inside would stall the pool and repeat on retry. Key it to the
	 * archived User id, which the restore reuses.
	 */
	const {nonce, nonceHash} = yield* generateNonce().pipe(
		// oxlint-disable-next-line effecttsgo/strict-effect-provide
		Effect.provide(HashingStub.layer(userHasherKey(archived.id))),
	)

	const now = yield* DateTime.now
	const db = yield* DB

	const restored = yield* db
		.transaction((tx) =>
			Effect.gen(function* () {
				/**
				 * Lock the grant group before re-checking the target. The locked scan
				 * returns raw columns, so read the target with the active flags after
				 * the lock: a rotation, close, or expiry that crossed while the lock
				 * waited is classified below instead of committing.
				 */
				const lockedGrants = yield* restoreGrantsQueries.selectByUsersArchiveIdForUpdate(
					{usersArchiveId: grant.usersArchiveId},
					tx,
				)

				const [target] = lockedGrants.some((locked) => locked.id === grant.id)
					? yield* restoreGrantsQueries.select({id: grant.id}, tx)
					: []

				if (!target || target.codeHash !== grant.codeHash)
					return yield* opsFailure({
						failureCause: 'RESTORE_GRANT_CODE_ROTATED',
						anonId: registeredAnonId,
						rateAllowance: Infinity,
						meta: {grantId: grant.id},
						message: RESTORE_CODE_INVALID_MESSAGE,
					})

				if (target.restoredAt !== null)
					return yield* createOpsFailure(RestoreAlreadyCompletedError)({
						failureCause: 'RESTORE_GRANT_ALREADY_COMPLETED',
						anonId: registeredAnonId,
						rateAllowance: Infinity,
						meta: {grantId: grant.id},
						message: RESTORE_ALREADY_RESTORED_MESSAGE,
					})

				if (!target.isWindowActive)
					return yield* createOpsFailure(RestoreGrantExpiredError)({
						failureCause: 'RESTORE_GRANT_EXPIRED',
						anonId: registeredAnonId,
						rateAllowance: Infinity,
						meta: {grantId: grant.id},
						message: RESTORE_GRANT_EXPIRED_MESSAGE,
					})

				if (!target.isCodeActive)
					return yield* opsFailure({
						failureCause: 'RESTORE_GRANT_CODE_EXPIRED',
						anonId: registeredAnonId,
						rateAllowance: Infinity,
						meta: {grantId: grant.id},
						message: RESTORE_CODE_EXPIRED_MESSAGE,
					})

				if (anchorToRearmEmail)
					yield* emailChangeRecoveriesQueries.lockAnchorEmail({anchorEmail: anchorToRearmEmail}, tx)

				const [restoredUser] = yield* usersCascades.restore(
					{
						archiveId: grant.usersArchiveId,
						/** ANCHOR restores to the old address; CURRENT to the current one */
						email: target.email,
					},
					{tx},
				)

				if (!restoredUser) return yield* Effect.die(new Error('Problem restoring the removed user'))

				/**
				 * A session failure rolls the whole restore back, so a successful
				 * restore always returns a live session.
				 */
				const createdSession = yield* createSession(
					{
						userId: restoredUser.id,
						ipAddress,
						userAgent,
						country,
						city,
						region,
						nonce,
						nonceHash,
						expectedAuthGeneration: restoredUser.authGeneration,
					},
					tx,
				)

				const retiredAnon = yield* retireAnon(
					{
						tokenData: anonTokenPayload,
						userId: restoredUser.id,
						ipAddress,
						userAgent,
						country,
						city,
						region,
					},
					tx,
				)

				/** The verified restore code proves this network for the restored account. */
				yield* recordTrustedSource({userId: restoredUser.id, ipAddress, tx})

				const access = yield* generateAccessToken({
					userId: restoredUser.id,
					sessionId: createdSession.id,
					sudoExpiresAt: DateTime.add(now, {milliseconds: SUDO_EXPIRATION_WINDOW}),
				})

				/**
				 * Close the grant group after every lock-waiting operation: the update
				 * re-checks the window and the verified target grant’s code against one
				 * database snapshot, so work that waited past either deadline rolls back
				 * instead of redeeming an expired grant/code.
				 */
				const closedGrants = yield* restoreGrantsQueries.markRestored(
					{
						usersArchiveId: grant.usersArchiveId,
						targetId: grant.id,
					},
					tx,
				)

				if (!closedGrants.some((closed) => closed.id === grant.id)) {
					/** Classify from the locked target with fresh active flags. */
					const [freshTarget] = yield* restoreGrantsQueries.select({id: grant.id}, tx)

					if (!freshTarget)
						return yield* opsFailure({
							failureCause: 'RESTORE_GRANT_CLOSE_FAILED',
							userId: restoredUser.id,
							rateAllowance: Infinity,
							meta: {grantId: grant.id},
							message: RESTORE_ALREADY_RESTORED_MESSAGE,
						})

					if (freshTarget.restoredAt !== null)
						return yield* createOpsFailure(RestoreAlreadyCompletedError)({
							failureCause: 'RESTORE_GRANT_ALREADY_COMPLETED',
							anonId: registeredAnonId,
							rateAllowance: Infinity,
							meta: {grantId: grant.id},
							message: RESTORE_ALREADY_RESTORED_MESSAGE,
						})

					if (!freshTarget.isWindowActive)
						return yield* createOpsFailure(RestoreGrantExpiredError)({
							failureCause: 'RESTORE_GRANT_EXPIRED',
							anonId: registeredAnonId,
							rateAllowance: Infinity,
							meta: {grantId: grant.id},
							message: RESTORE_GRANT_EXPIRED_MESSAGE,
						})

					if (!freshTarget.isCodeActive)
						return yield* opsFailure({
							failureCause: 'RESTORE_GRANT_CODE_EXPIRED',
							anonId: registeredAnonId,
							rateAllowance: Infinity,
							meta: {grantId: grant.id},
							message: RESTORE_CODE_EXPIRED_MESSAGE,
						})

					return yield* opsFailure({
						failureCause: 'RESTORE_GRANT_CLOSE_FAILED',
						userId: restoredUser.id,
						rateAllowance: Infinity,
						meta: {grantId: grant.id},
						message: RESTORE_ALREADY_RESTORED_MESSAGE,
					})
				}

				/**
				 * Re-arm the optional CURRENT anchor as the final guarded write after
				 * every lock-waiting step and the grant close. The INSERT ... SELECT
				 * checks the archived anchor window at this statement, so an expired
				 * anchor is never inserted and no recovery code is sent.
				 */
				let rearmedAnchor: {anchorEmail: string; windowExpiresAt: Date} | null = null

				if (target.kind === 'CURRENT' && anchorCode !== null) {
					const [liveAnchor] = yield* emailChangeRecoveriesQueries.insertRearmedAnchor(
						{
							usersArchiveId: grant.usersArchiveId,
							userId: restoredUser.id,
							codeHash: anchorCode.codeHash,
						},
						tx,
					)

					if (liveAnchor)
						rearmedAnchor = {
							anchorEmail: liveAnchor.anchorEmail,
							windowExpiresAt: liveAnchor.windowExpiresAt,
						}
				}

				return {
					restoredUser,
					rearmedAnchor,
					session: createdSession,
					access,
					retiredAnon,
				}
			}),
		)
		.pipe(
			// Restoring can archive a merged-away ban inside the transaction, so a
			// concurrent archive race must roll back and retry like any other archive.
			retryTransientOrArchiveRace,
			Effect.mapError((error) =>
				Schema.is(EffectDrizzleQueryError)(error) &&
				extractPgConstraint(error) === emailLowerUniqueIndex
					? opsFailure({
							failureCause: 'RESTORE_ADDRESS_TAKEN',
							anonId: registeredAnonId,
							rateAllowance: Infinity,
							meta: {grantId: grant.id},
							message: RESTORE_ADDRESS_TAKEN_MESSAGE,
						})
					: error,
			),
		)

	if (restored.rearmedAnchor && anchorCode)
		yield* sendEmailChangeRecoveryCode({
			to: restored.rearmedAnchor.anchorEmail,
			code: anchorCode.code,
			windowExpiresAt: restored.rearmedAnchor.windowExpiresAt,
			timezone,
		}).pipe(
			Effect.ignore({
				log: true,
				message: 'Failed to dispatch the restored anchor code',
			}),
		)

	const {session, access, retiredAnon, restoredUser} = restored
	const anchorRearmed = restored.rearmedAnchor !== null

	return {
		session,
		access,
		logging: {
			anonId: null,
			anonsArchiveId: retiredAnon.archiveId,
			userId: restoredUser.id,
			meta: {anchorRearmed},
		},
	}
})

export const restoreUser = createOpsFn({
	fn: _restoreUser,
	label: 'AUTH_USERS_RESTORE_USER',
})
