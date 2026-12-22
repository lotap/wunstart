import {Effect} from 'effect'

import {claimAndCaptureEvaluatedAt} from '#/db/helpers/evaluated-at-fns.ts'
import {DB} from '#/db/index.ts'
import * as restoreGrantsQueries from '#/db/models/user-restore-grants/queries.ts'
import type {RestoreGrantKind} from '#/db/models/user-restore-grants/schemas.ts'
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
 * The response body and status are identical whether or not the grant exists,
 * and a render or send failure is logged without changing the response. Only a
 * resolved grant awaits render and transport delivery, so response timing can
 * still distinguish a live grant from a miss; that narrow residual oracle is
 * accepted because the grant id is an unguessable capability handle. The stored
 * window never extends; only the code clock restarts, and the resend floor
 * serializes resend clicks. The success activity carries weight zero so an
 * unauthenticated send cannot ban the User.
 */
const _resendRestoreCode = Effect.fn('resendRestoreCode')(function* ({
	input: {grantId},
	ipAddress,
	timezone,
	anonTokenPayload,
}: {
	input: (typeof RestoreGrantCredentials)['Type']
	ipAddress: string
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

	/**
	 * Hash even when the grant is unknown, so the miss path still performs the
	 * same derivation work; delivery timing is the accepted residual noted above.
	 */
	const nextRestoreCode = yield* generateRestoreCode().pipe(withPreAuthHashing(ipAddress))

	let sent: {
		grantId: string
		email: string
		kind: RestoreGrantKind
		createdAt: Date
		windowExpiresAt: Date
	} | null = null

	if (grant) {
		const db = yield* DB

		/**
		 * Lock the grant row before the guarded rotation. A restore transaction
		 * holds this lock through later waits and can roll back past expiry; the
		 * lock wait therefore happens before the window/floor/restored checks.
		 */
		const [rotated] = yield* retryRollbackSafeDb(
			db.transaction((tx) =>
				Effect.gen(function* () {
					const {
						claimed: [locked],
						evaluatedAt,
					} = yield* claimAndCaptureEvaluatedAt(
						tx,
						restoreGrantsQueries.lockForUpdate({id: grant.id}, tx),
					)

					if (!locked) return []

					return yield* restoreGrantsQueries.rotateCode(
						{
							id: grant.id,
							codeHash: grant.codeHash,
							nextCodeHash: nextRestoreCode.codeHash,
							evaluatedAt,
						},
						tx,
					)
				}),
			),
		)

		/** A refused floor, an expired or closed grant, or a concurrent resend sends nothing */
		if (rotated)
			sent = {
				grantId: rotated.id,
				email: rotated.email,
				kind: rotated.kind,
				createdAt: rotated.createdAt,
				windowExpiresAt: rotated.windowExpiresAt,
			}
	}

	if (sent) {
		/** Resend is not a removal event: only the grant facts and request timezone travel */
		yield* sendAccountRemovalNotice({
			to: sent.email,
			code: nextRestoreCode.code,
			grantId: sent.grantId,
			kind: sent.kind,
			occurredAt: sent.createdAt,
			windowExpiresAt: sent.windowExpiresAt,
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

export const resendRestoreCode = createOpsFn({
	fn: _resendRestoreCode,
	label: 'AUTH_USERS_RESEND_RESTORE_CODE',
})
