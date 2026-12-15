import {DateTime, Effect} from 'effect'

import * as restoreGrantsQueries from '#/db/models/user-restore-grants/queries.ts'
import {createOpsFn} from '#/db/ops/_create-ops-fn.ts'
import {retryRollbackSafeDb} from '#/db/ops/_retry.ts'
import {withPreAuthHashing} from '#/db/ops/auth/_pre-auth-hasher.ts'
import type {AnonTokenPayloadCustomClaims} from '#/db/ops/auth/tokens/_anon-token.ts'
import type {RestoreGrantCredentials} from '#/isomorphic/validations/auth.ts'

import {sendAccountRemovalNotice} from './_account-removal-notifications.ts'
import {checkRestoreUserAccess} from './_restore-user-access.ts'
import {generateRestoreCode} from './_restore-user-code.ts'

/**
 * Rotate a restore grant's code and send it again.
 *
 * The response is identical whether or not the grant exists: only the inbox
 * owner learns anything from delivery. The stored window never extends; only
 * the code clock restarts, and the one-minute floor serializes resend clicks.
 * The success activity carries weight zero so an unauthenticated send cannot
 * ban the User.
 */
const _resendRestoreCode = Effect.fn('resendRestoreCode')(function* ({
	input: {grantId},
	ipAddress,
	userAgent,
	country,
	city,
	region,
	timezone,
	anonTokenPayload,
}: {
	input: (typeof RestoreGrantCredentials)['Type']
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

		/** Hash even when the grant is unknown, so timing does not reveal existence */
		const nextRestoreCode = yield* generateRestoreCode().pipe(withPreAuthHashing(ipAddress))

		let sent: {
			grantId: string
			email: string
			kind: 'CURRENT' | 'ANCHOR'
			windowExpiresAt: Date
		} | null = null

		if (grant) {
			const [rotated] = yield* restoreGrantsQueries
				.rotateCode({
					id: grant.id,
					codeHash: grant.codeHash,
					nextCodeHash: nextRestoreCode.codeHash,
				})
				.pipe(retryRollbackSafeDb)

			/** A refused floor, a closed grant, or a concurrent resend sends nothing */
			if (rotated)
				sent = {
					grantId: rotated.id,
					email: rotated.email,
					kind: rotated.kind,
					windowExpiresAt: rotated.windowExpiresAt,
				}
		}

		if (sent) {
			const occurredAt = DateTime.toDate(yield* DateTime.now)

			yield* sendAccountRemovalNotice({
				to: sent.email,
				code: nextRestoreCode.code,
				grantId: sent.grantId,
				kind: sent.kind,
				occurredAt,
				windowExpiresAt: sent.windowExpiresAt,
				ipAddress,
				userAgent,
				country,
				city,
				region,
				timezone,
			}).pipe(
				Effect.ignore({
					log: true,
					message: 'Failed to dispatch the resend account removal notice',
				}),
			)
		}

		return {
			ok: true as const,
			logging: {
				anonId: registeredAnonId,
				/** Weight 0: an unauthenticated send a stranger can trigger for a guessed grant id */
				weight: 0,
				meta: {codeDelivery: sent ? 'rotated' : 'suppressed'},
			},
		}
	})
})

export const resendRestoreCode = createOpsFn({
	fn: _resendRestoreCode,
	label: 'AUTH_USERS_RESEND_RESTORE_CODE',
})
