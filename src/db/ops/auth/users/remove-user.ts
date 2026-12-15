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
 * Removes the signed-in user and opens restore grants for the current address
 * and, when live, the recovery anchor. Codes are hashed before the transaction;
 * notices are best-effort afterward.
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

		const currentRestoreCode = yield* generateRestoreCode()

		const db = yield* DB

		/**
		 * Hash outside the transaction. If an anchor appears after the pre-read,
		 * retry once with a fresh code instead of dropping the ANCHOR grant.
		 */
		const {removed, anchorRestoreCode} = yield* Effect.gen(function* () {
			const [anchorBeforeRemoval] = yield* emailChangeRecoveriesQueries.selectByUser({userId})
			const anchorCode = anchorBeforeRemoval?.isWindowActive ? yield* generateRestoreCode() : null

			const attemptRemoval = (
				code: Effect.Success<ReturnType<typeof generateRestoreCode>> | null,
			) =>
				retryTransientOrArchiveRace(
					db.transaction((tx) =>
						Effect.gen(function* () {
							/** Lock the row so a concurrent email change or removal serializes behind us */
							const [user] = yield* usersQueries.selectForUpdate({id: userId}, tx)

							/** Another removal already finished. */
							if (!user) return {kind: 'already-removed' as const}

							const [anchor] = yield* emailChangeRecoveriesQueries.selectByUser({userId}, tx)

							if (anchor?.isWindowActive && code === null)
								return {kind: 'anchor-code-needed' as const}

							const [archived] = yield* archiveUser({id: userId}, {tx})

							if (!archived)
								return yield* Effect.die(new Error('Problem archiving the removed user'))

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

							if (anchor?.isWindowActive && code !== null)
								grants.push({
									usersArchiveId: archived.archiveId,
									kind: 'ANCHOR',
									email: anchor.anchorEmail,
									codeHash: code.codeHash,
								})

							const insertedGrants = yield* restoreGrantsQueries.insert(grants, tx)

							const currentGrant = insertedGrants.find((grant) => grant.kind === 'CURRENT')

							if (!currentGrant)
								return yield* Effect.die(new Error('Problem opening the current restore grant'))

							return {kind: 'removed' as const, currentGrant, grants: insertedGrants}
						}),
					),
				)

			const first = yield* attemptRemoval(anchorCode)

			if (first.kind !== 'anchor-code-needed')
				return {removed: first.kind === 'removed' ? first : null, anchorRestoreCode: anchorCode}

			const retryAnchorCode = yield* generateRestoreCode()
			const retry = yield* attemptRemoval(retryAnchorCode)

			if (retry.kind === 'anchor-code-needed')
				return yield* Effect.die(new Error('Removal anchor changed while preparing the removal'))

			return {removed: retry.kind === 'removed' ? retry : null, anchorRestoreCode: retryAnchorCode}
		})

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
