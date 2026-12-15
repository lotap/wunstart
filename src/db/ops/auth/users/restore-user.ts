import {EffectDrizzleQueryError} from 'drizzle-orm/effect-core'
import {DateTime, Effect, Schema} from 'effect'

import {DB} from '#/db/index.ts'
import * as bansQueries from '#/db/models/bans/queries.ts'
import * as emailChangeRecoveriesQueries from '#/db/models/email-change-recoveries/queries.ts'
import * as restoreGrantsQueries from '#/db/models/user-restore-grants/queries.ts'
import * as usersCascades from '#/db/models/users/cascades.ts'
import {createOpsFn} from '#/db/ops/_create-ops-fn.ts'
import {extractPgError} from '#/db/ops/_extract-pg-error.ts'
import {retryTransientOrArchiveRace} from '#/db/ops/_retry.ts'
import {userHasherKey} from '#/db/ops/auth/_hasher-key.ts'
import {verifyTarget} from '#/db/ops/auth/_hashing.ts'
import {withPreAuthHashing} from '#/db/ops/auth/_pre-auth-hasher.ts'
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
	RESTORE_LINK_EXPIRED_MESSAGE,
	RESTORE_LINK_INVALID_MESSAGE,
} from './_messages.ts'
import {checkRestoreUserAccess} from './_restore-user-access.ts'
import {generateRestoreCode} from './_restore-user-code.ts'
import {RestoreAlreadyCompletedError, RestoreLinkExpiredError} from './restore-user-errors.ts'

/**
 * Restores a removed User from a grant id and code. A valid CURRENT restore
 * re-arms the live anchor; a live User ban restores the account but withholds
 * the session. Unknown grants still burn the same hash work.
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
	return yield* Effect.gen(function* () {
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
				message: RESTORE_LINK_INVALID_MESSAGE,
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

			return yield* createOpsFailure(RestoreLinkExpiredError)({
				failureCause: 'RESTORE_GRANT_LINK_EXPIRED',
				anonId: registeredAnonId,
				rateAllowance: Infinity,
				meta: {grantId: grant.id},
				message: RESTORE_LINK_EXPIRED_MESSAGE,
			})
		}

		if (!grant.isCodeActive)
			return yield* opsFailure({
				failureCause: 'RESTORE_GRANT_CODE_EXPIRED',
				anonId: registeredAnonId,
				rateAllowance: Infinity,
				meta: {grantId: grant.id},
				message: RESTORE_CODE_EXPIRED_MESSAGE,
			})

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
		const anchorCode =
			grant.kind === 'CURRENT'
				? yield* Effect.gen(function* () {
						const [anchor] = yield* emailChangeRecoveriesQueries.archiveSelectLiveByUsersArchiveId({
							usersArchiveId: grant.usersArchiveId,
						})

						if (!anchor) return null

						return yield* generateRestoreCode().pipe(withPreAuthHashing(ipAddress))
					})
				: null

		const db = yield* DB

		const restored = yield* db
			.transaction((tx) =>
				Effect.gen(function* () {
					/** Lock the grant group before re-checking the target. */
					const lockedGrants = yield* restoreGrantsQueries.selectByUsersArchiveIdForUpdate(
						{usersArchiveId: grant.usersArchiveId},
						tx,
					)

					const target = lockedGrants.find((locked) => locked.id === grant.id)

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
						return yield* createOpsFailure(RestoreLinkExpiredError)({
							failureCause: 'RESTORE_GRANT_LINK_EXPIRED',
							anonId: registeredAnonId,
							rateAllowance: Infinity,
							meta: {grantId: grant.id},
							message: RESTORE_LINK_EXPIRED_MESSAGE,
						})

					if (!target.isCodeActive)
						return yield* opsFailure({
							failureCause: 'RESTORE_GRANT_CODE_EXPIRED',
							anonId: registeredAnonId,
							rateAllowance: Infinity,
							meta: {grantId: grant.id},
							message: RESTORE_CODE_EXPIRED_MESSAGE,
						})

					const [restoredUser] = yield* usersCascades.restore(
						{
							archiveId: grant.usersArchiveId,
							/** ANCHOR restores to the old address; CURRENT to the current one */
							email: target.email,
							anchorCodeHash: anchorCode?.codeHash ?? null,
						},
						{tx},
					)

					if (!restoredUser)
						return yield* Effect.die(new Error('Problem restoring the removed user'))

					/** App-owned restores run here, keyed by usersArchiveId. */

					const closedGrants = yield* restoreGrantsQueries.markRestored(
						{usersArchiveId: grant.usersArchiveId},
						tx,
					)

					if (!closedGrants.length)
						return yield* opsFailure({
							failureCause: 'RESTORE_GRANT_CLOSE_FAILED',
							userId: restoredUser.id,
							rateAllowance: Infinity,
							meta: {grantId: grant.id},
							message: RESTORE_ALREADY_RESTORED_MESSAGE,
						})

					return {restoredUser, kind: target.kind}
				}),
			)
			.pipe(
				// Restoring can archive a merged-away ban inside the transaction, so a
				// concurrent archive race must roll back and retry like any other archive.
				retryTransientOrArchiveRace,
				Effect.mapError((error) =>
					Schema.is(EffectDrizzleQueryError)(error) && extractPgError(error) === 'UniqueViolation'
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

		if (restored.kind === 'CURRENT' && anchorCode !== null) {
			const [rearmedAnchor] = yield* emailChangeRecoveriesQueries.selectByUser({
				userId: restored.restoredUser.id,
			})

			if (rearmedAnchor?.isWindowActive)
				yield* sendEmailChangeRecoveryCode({
					to: rearmedAnchor.anchorEmail,
					code: anchorCode.code,
					windowExpiresAt: rearmedAnchor.windowExpiresAt,
					timezone,
				}).pipe(
					Effect.ignore({
						log: true,
						message: 'Failed to dispatch the restored anchor code',
					}),
				)
		}

		const [activeBan] = yield* bansQueries.selectActiveByUser({
			userId: restored.restoredUser.id,
		})

		const bannedUntil = activeBan?.expiresAt ?? null

		let sessionResult: {
			session: Effect.Success<ReturnType<typeof createSession>>
			access: Effect.Success<ReturnType<typeof generateAccessToken>>
			retiredAnon: Effect.Success<ReturnType<typeof retireAnon>>
		} | null = null

		if (bannedUntil === null) {
			const now = yield* DateTime.now

			/** The nonce hash is Argon2 work, so it runs before the session transaction */
			const {nonce, nonceHash} = yield* generateNonce().pipe(
				// oxlint-disable-next-line effecttsgo/strict-effect-provide
				Effect.provide(HashingStub.layer(userHasherKey(restored.restoredUser.id))),
			)

			sessionResult = yield* db
				.transaction((tx) =>
					Effect.gen(function* () {
						const [createdSession, retiredAnon] = yield* Effect.all(
							[
								createSession(
									{
										userId: restored.restoredUser.id,
										ipAddress,
										userAgent,
										country,
										city,
										region,
										nonce,
										nonceHash,
										expectedSessionGeneration: restored.restoredUser.sessionGeneration,
									},
									tx,
								),
								retireAnon(
									{
										tokenData: anonTokenPayload,
										userId: restored.restoredUser.id,
										ipAddress,
										userAgent,
										country,
										city,
										region,
									},
									tx,
								),
							],
							{concurrency: 'unbounded'},
						)

						const access = yield* generateAccessToken({
							userId: restored.restoredUser.id,
							sessionId: createdSession.id,
							sudoExpiresAt: DateTime.add(now, {milliseconds: SUDO_EXPIRATION_WINDOW}),
						})

						return {session: createdSession, access, retiredAnon}
					}),
				)
				.pipe(
					retryTransientOrArchiveRace,
					/**
					 * A revocation that won before the session insert leaves the User
					 * restored but without a session. The owner can sign in by email.
					 */
					Effect.catchTag('SessionGenerationChangedError', () => Effect.succeed(null)),
				)
		}

		return {
			restored: true as const,
			bannedUntil,
			session: sessionResult?.session ?? null,
			access: sessionResult?.access ?? null,
			logging: sessionResult
				? {
						anonId: null,
						anonsArchiveId: sessionResult.retiredAnon.archiveId,
						userId: restored.restoredUser.id,
						meta: {
							banned: false,
							anchorRearmed: restored.kind === 'CURRENT' && anchorCode !== null,
						},
					}
				: {
						anonId: registeredAnonId,
						userId: restored.restoredUser.id,
						meta: {
							banned: bannedUntil !== null,
							noSession: bannedUntil === null,
							anchorRearmed: restored.kind === 'CURRENT' && anchorCode !== null,
						},
					},
		}
	})
})

export const restoreUser = createOpsFn({
	fn: _restoreUser,
	label: 'AUTH_USERS_RESTORE_USER',
})
