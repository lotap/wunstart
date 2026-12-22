import {Effect, type DateTime} from 'effect'

import {DB} from '#/db/index.ts'
import * as liveAnchorGrantsQueries from '#/db/models/email-change-recoveries---user-restore-grants/queries.ts'
import * as emailChangeRecoveriesQueries from '#/db/models/email-change-recoveries/queries.ts'
import * as restoreGrantsQueries from '#/db/models/user-restore-grants/queries.ts'
import type {RestoreGrantKind} from '#/db/models/user-restore-grants/schemas.ts'
import {archive as archiveUser} from '#/db/models/users/cascades.ts'
import * as usersQueries from '#/db/models/users/queries.ts'
import {createOpsFn} from '#/db/ops/_create-ops-fn.ts'
import {retryTransientOrArchiveRace} from '#/db/ops/_retry.ts'
import {assertAccountChangeAllowed} from '#/db/ops/auth/_assert-account-change.ts'
import {userHasherKey} from '#/db/ops/auth/_hasher-key.ts'
import {retireUserPasscodes} from '#/db/ops/auth/_retire-user-passcodes.ts'
import {GENERIC_AUTH_FAILURE_MESSAGE} from '#/db/ops/auth/messages.ts'
import {assertLiveSessionForUpdate} from '#/db/ops/auth/sessions/_verify-live-session.ts'
import {generateAnonToken} from '#/db/ops/auth/tokens/_anon-token.ts'
import {opsFailure} from '#/db/ops/ops-error.ts'
import {HashingStub} from '#/db/ops/service-bindings.ts'

import {sendAccountRemovalNotice} from './_account-removal-notifications.ts'
import {generateRestoreCode} from './_restore-user-code.ts'

type OpenedGrant = Effect.Success<ReturnType<typeof restoreGrantsQueries.insert>>[number]

type RemovalOutcome =
	| {status: 'removed-concurrently'}
	| {status: 'opened-grants'; currentGrant: OpenedGrant; grants: OpenedGrant[]}

/**
 * Removes the signed-in user and opens restore grants for the current address
 * and, when live, the recovery anchor. Codes are hashed before the transaction;
 * a concurrent identity change aborts the locked removal; notices are
 * best-effort afterward.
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
		/**
		 * Capture the generation before checking that the session is live. A
		 * sign-out before the check fails it; a sign-out after fails the locked
		 * session revalidation in the removal transaction (sign-out-all also
		 * changes the generation and fails the locked removal).
		 */
		const [entryIdentity] = yield* usersQueries.selectAuthGeneration({id: userId})

		const session = yield* assertAccountChangeAllowed({
			ipAddress,
			userId,
			refreshToken,
			sudoExpiresAt,
		})

		if (!entryIdentity)
			return yield* opsFailure({
				failureCause: 'USER_NOT_FOUND',
				/** meta, not the userId column: the referenced user may no longer exist, which would violate the FK */
				meta: {userId},
				rateAllowance: 4,
				message: GENERIC_AUTH_FAILURE_MESSAGE,
			})

		const currentRestoreCode = yield* generateRestoreCode()

		const db = yield* DB

		/**
		 * Hash outside the transaction. The locked transaction re-reads the anchor
		 * with execution-clock flags, so a window that closes while the lock waits
		 * drops the ANCHOR grant; any concurrent email change that could arm or
		 * replace one bumps the auth generation and is rejected above.
		 */
		const [anchorBeforeRemoval] = yield* emailChangeRecoveriesQueries.selectByUser({userId})
		const anchorCode = anchorBeforeRemoval?.isWindowActive ? yield* generateRestoreCode() : null

		const attemptRemoval = (code: Effect.Success<ReturnType<typeof generateRestoreCode>> | null) =>
			retryTransientOrArchiveRace(
				db.transaction((tx) =>
					Effect.gen(function* () {
						/** Lock the row so a concurrent email change or removal serializes behind us */
						const [lockedUser] = yield* usersQueries.selectIdentityForUpdate({id: userId}, tx)

						/** Another removal already finished. */
						if (!lockedUser) return {status: 'removed-concurrently'} satisfies RemovalOutcome

						/** A revocation or identity change that committed after the read wins */
						if (lockedUser.authGeneration !== entryIdentity.authGeneration)
							return yield* opsFailure({
								failureCause: 'AUTH_GENERATION_CHANGED',
								userId,
								rateAllowance: Infinity,
								message: GENERIC_AUTH_FAILURE_MESSAGE,
							})
						yield* assertLiveSessionForUpdate({sessionId: session.id, userId, tx})

						const [anchor] = yield* emailChangeRecoveriesQueries.selectByUser({userId}, tx)

						/**
						 * An anchor live here without a pre-hashed code would mean an anchor
						 * appeared without an auth-generation bump; fail rather than silently
						 * drop the ANCHOR grant.
						 */
						if (anchor?.isWindowActive && code === null)
							return yield* Effect.die(
								new Error('Problem preparing the recovery anchor restore code'),
							)

						const [archived] = yield* archiveUser({id: userId}, {tx})

						if (!archived) return yield* Effect.die(new Error('Problem archiving the removed user'))

						/**
						 * The users cascade already archived user-keyed rows with
						 * `usersArchiveId`; also retire anon-keyed sign-in/sign-up rows for the
						 * removed address only. Never sweep the anchor address: it may now
						 * belong to another active account, and restore's
						 * `RESTORE_ADDRESS_TAKEN` check owns that race.
						 *
						 * Accepted residual: the user-row lock does not serialize an
						 * unauthenticated passcode request for this email, so one in flight
						 * during this transaction can still land an anon-keyed row after this
						 * sweep. Inbox control already permits a fresh sign-up, so that row is
						 * not an authorization bypass.
						 */
						yield* retireUserPasscodes({emails: [lockedUser.email]}, {tx})

						/**
						 * The archive cascade archived any anchor that was active for
						 * this removal. Read the removal-archived row with execution-
						 * clock flags after every wait, so an anchor whose window closed
						 * during the archive or passcode work does not open an ANCHOR
						 * restore grant.
						 */
						const [liveAnchor] =
							yield* emailChangeRecoveriesQueries.archiveSelectLiveByUsersArchiveId(
								{usersArchiveId: archived.archiveId},
								tx,
							)

						const grants: Array<{
							usersArchiveId: bigint
							kind: RestoreGrantKind
							email: string
							codeHash: string
						}> = [
							{
								usersArchiveId: archived.archiveId,
								kind: 'CURRENT',
								email: lockedUser.email,
								codeHash: currentRestoreCode.codeHash,
							},
						]

						if (liveAnchor && code !== null)
							grants.push({
								usersArchiveId: archived.archiveId,
								kind: 'ANCHOR',
								email: liveAnchor.anchorEmail,
								codeHash: code.codeHash,
							})

						const insertedGrants = yield* restoreGrantsQueries.insert(grants, tx)

						/**
						 * The last write re-checks the archived anchor window at
						 * execution time and deletes the candidate ANCHOR grant if it
						 * expired after the read, so the returned grant group contains
						 * no closed ANCHOR grant.
						 */
						const expiredAnchorGrants = yield* liveAnchorGrantsQueries.deleteAnchorGrantUnlessLive(
							{usersArchiveId: archived.archiveId},
							tx,
						)

						const expiredAnchorIds = new Set(expiredAnchorGrants.map((grant) => grant.id))

						const openedGrants = expiredAnchorIds.size
							? insertedGrants.filter((grant) => !expiredAnchorIds.has(grant.id))
							: insertedGrants

						const currentGrant = openedGrants.find((grant) => grant.kind === 'CURRENT')

						if (!currentGrant)
							return yield* Effect.die(new Error('Problem opening the current restore grant'))

						return {
							status: 'opened-grants',
							currentGrant,
							grants: openedGrants,
						} satisfies RemovalOutcome
					}),
				),
			)

		const outcome = yield* attemptRemoval(anchorCode)

		if (outcome.status === 'opened-grants') {
			/** The current grant carries the removal deadline both notices render */
			const context = {
				occurredAt: outcome.currentGrant.createdAt,
				windowExpiresAt: outcome.currentGrant.windowExpiresAt,
				ipAddress,
				userAgent,
				country,
				city,
				region,
				timezone,
			}

			yield* sendAccountRemovalNotice({
				to: outcome.currentGrant.email,
				code: currentRestoreCode.code,
				grantId: outcome.currentGrant.id,
				kind: 'CURRENT',
				...context,
			}).pipe(Effect.ignore({log: true, message: 'Failed to dispatch the account removal notice'}))

			const anchorGrant = outcome.grants.find((grant) => grant.kind === 'ANCHOR')

			if (anchorGrant && anchorCode !== null)
				yield* sendAccountRemovalNotice({
					to: anchorGrant.email,
					code: anchorCode.code,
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
