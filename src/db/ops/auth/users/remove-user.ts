import {Effect, type DateTime} from 'effect'

import {DB} from '#/db/index.ts'
import * as emailChangeRecoveriesQueries from '#/db/models/email-change-recoveries/queries.ts'
import * as restoreGrantsQueries from '#/db/models/user-restore-grants/queries.ts'
import {archive as archiveUser} from '#/db/models/users/cascades.ts'
import * as usersQueries from '#/db/models/users/queries.ts'
import {createOpsFn} from '#/db/ops/_create-ops-fn.ts'
import {retryTransientOrArchiveRace} from '#/db/ops/_retry.ts'
import {assertAccountChangeAllowed} from '#/db/ops/auth/_assert-account-change.ts'
import {userHasherKey} from '#/db/ops/auth/_hasher-key.ts'
import {generateAnonToken} from '#/db/ops/auth/tokens/_anon-token.ts'
import {HashingStub} from '#/db/ops/service-bindings.ts'

import {sendAccountRemovalNotice} from './_account-removal-notifications.ts'
import {generateRestoreCode} from './_restore-user-code.ts'

/**
 * Remove the signed-in user's account.
 *
 * Requires fresh identity verification (sudo). A stale one must re-verify via
 * password-reverify/email-reverify first. In one transaction the user is
 * archived and gets a current restore grant, plus an anchor grant when the
 * recovery anchor is still live. Both codes are hashed before the transaction;
 * the removal notices are best-effort after it. The success activity this op
 * logs afterwards resolves its own userId to the users_archive id when the FK
 * proves the row has moved.
 */
const _removeUser = Effect.fn('removeUser')(function* ({
	ipAddress,
	userAgent,
	country,
	city,
	region,
	timezone,
	userId,
	sudoExpiresAt,
	refreshToken,
}: {
	ipAddress: string
	userAgent: string
	country: string
	city: string | null
	region: string | null
	timezone: string | null
	userId: string
	sudoExpiresAt?: DateTime.Utc
	refreshToken: string
}) {
	return yield* Effect.gen(function* () {
		yield* assertAccountChangeAllowed({ipAddress, userId, refreshToken, sudoExpiresAt})

		/**
		 * The live-anchor read only decides whether an anchor code is worth hashing.
		 * The transaction re-reads the anchor under the user lock; the grant row is
		 * the snapshot.
		 */
		const [anchorBeforeRemoval] = yield* emailChangeRecoveriesQueries.selectByUser({userId})

		const currentRestoreCode = yield* generateRestoreCode()

		const anchorRestoreCode = anchorBeforeRemoval?.isWindowActive
			? yield* generateRestoreCode()
			: null

		const db = yield* DB

		const removed = yield* retryTransientOrArchiveRace(
			db.transaction((tx) =>
				Effect.gen(function* () {
					/** Lock the row so a concurrent email change or removal serializes behind us */
					const [user] = yield* usersQueries.selectForUpdate({id: userId}, tx)

					/**
					 * A concurrent removal already reached the desired end state. There is
					 * no second grant group to open for an archived user.
					 */
					if (!user) return null

					const [anchor] = yield* emailChangeRecoveriesQueries.selectByUser({userId}, tx)

					const [archived] = yield* archiveUser({id: userId}, {tx})

					if (!archived) return yield* Effect.die(new Error('Problem archiving the removed user'))

					const grants: Array<{
						usersArchiveId: bigint
						kind: 'CURRENT' | 'ANCHOR'
						email: string
						codeHash: string
					}> = [
						{
							usersArchiveId: archived.archiveId,
							kind: 'CURRENT',
							email: user.email,
							codeHash: currentRestoreCode.codeHash,
						},
					]

					if (anchor?.isWindowActive && anchorRestoreCode !== null)
						grants.push({
							usersArchiveId: archived.archiveId,
							kind: 'ANCHOR',
							email: anchor.anchorEmail,
							codeHash: anchorRestoreCode.codeHash,
						})

					const insertedGrants = yield* restoreGrantsQueries.insert(grants, tx)

					const currentGrant = insertedGrants.find((grant) => grant.kind === 'CURRENT')

					if (!currentGrant)
						return yield* Effect.die(new Error('Problem opening the current restore grant'))

					return {currentGrant, grants: insertedGrants}
				}),
			),
		)

		if (removed) {
			/** The current grant carries the removal deadline both notices render */
			const context = {
				occurredAt: removed.currentGrant.createdAt,
				windowExpiresAt: removed.currentGrant.windowExpiresAt,
				ipAddress,
				userAgent,
				country,
				city,
				region,
				timezone,
			}

			yield* sendAccountRemovalNotice({
				to: removed.currentGrant.email,
				code: currentRestoreCode.code,
				grantId: removed.currentGrant.id,
				kind: 'CURRENT',
				...context,
			}).pipe(Effect.ignore({log: true, message: 'Failed to dispatch the account removal notice'}))

			const anchorGrant = removed.grants.find((grant) => grant.kind === 'ANCHOR')

			if (anchorGrant && anchorRestoreCode !== null)
				yield* sendAccountRemovalNotice({
					to: anchorGrant.email,
					code: anchorRestoreCode.code,
					grantId: anchorGrant.id,
					kind: 'ANCHOR',
					...context,
				}).pipe(
					Effect.ignore({
						log: true,
						message: 'Failed to dispatch the account removal anchor notice',
					}),
				)
		}

		/** Create a new anon token so the client leaves with a clean anonymous identity */
		const anonToken = yield* generateAnonToken({
			ipAddresses: [ipAddress],
			userAgents: [userAgent],
			countries: [country],
			cities: city ? [city] : [],
			regions: region ? [region] : [],
		})

		return {anonToken}
	}).pipe(
		// oxlint-disable-next-line effecttsgo/strict-effect-provide
		Effect.provide(HashingStub.layer(userHasherKey(userId))),
	)
})

export const removeUser = createOpsFn({
	fn: _removeUser,
	label: 'AUTH_USERS_REMOVE_USER',
})
