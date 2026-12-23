import {and, eq, inArray, sql} from 'drizzle-orm'
import {Effect} from 'effect'

import {createArchiveFn} from '#/db/helpers/archive-fns.ts'
import {captureEvaluatedAt, isLiveAt} from '#/db/helpers/evaluated-at-fns.ts'
import {createRestoreFn} from '#/db/helpers/restore-fns.ts'
import type {Tx} from '#/db/helpers/types.ts'
import {
	activeTable as activities,
	archiveTable as activitiesArchive,
} from '#/db/models/activities/schemas.ts'
import {archiveTable as anonsArchive} from '#/db/models/anons/schemas.ts'
import * as bansCascades from '#/db/models/bans/cascades.ts'
import {mergedBanExpiresAt} from '#/db/models/bans/queries.ts'
import {activeTable as bans, archiveTable as bansArchive} from '#/db/models/bans/schemas.ts'
import * as emailChangeRecoveriesCascades from '#/db/models/email-change-recoveries/cascades.ts'
import {archiveTable as emailChangeRecoveriesArchive} from '#/db/models/email-change-recoveries/schemas.ts'
import * as emailVerificationsCascades from '#/db/models/email-verifications/cascades.ts'
import {archiveTable as emailVerificationsArchive} from '#/db/models/email-verifications/schemas.ts'
import * as sessionsCascades from '#/db/models/sessions/cascades.ts'
import {archiveTable as sessionsArchive} from '#/db/models/sessions/schemas.ts'
import * as trustedSourcesCascades from '#/db/models/trusted-sources/cascades.ts'
import {archiveTable as trustedSourcesArchive} from '#/db/models/trusted-sources/schemas.ts'

import * as queries from './queries.ts'
import {activeTable, archiveTable} from './schemas.ts'

/** Adds given id to the usersArchive, handles related cascades, and removes it from users */
export const archive = createArchiveFn({
	selectFn: queries.select,
	activeTable,
	archiveTable,
	cascades: (tx, id, [archiveId]) => {
		return [
			tx
				.update(activities)
				.set({usersArchiveId: archiveId, userId: null})
				.where(eq(activities.userId, id)),

			tx.update(bans).set({usersArchiveId: archiveId, userId: null}).where(eq(bans.userId, id)),

			// A count mismatch from a session/verification archive (concurrent write)
			// aborts the whole deletion. Never archive fewer rows than were selected.
			// Zero matching rows is an expected state and continues
			sessionsCascades
				.archiveByUser({userId: id}, {tx, extraData: {usersArchiveId: archiveId}})
				.pipe(
					// A user without any session has nothing to cascade, which is an
					// expected state, not an error; aborting here would roll back the whole deletion
					Effect.catchTag('ArchiveNotFoundError', () => Effect.void),
				),

			emailVerificationsCascades
				.archiveByUser({userId: id}, {tx, extraData: {usersArchiveId: archiveId}})
				.pipe(
					// Likewise for pending email verifications
					Effect.catchTag('ArchiveNotFoundError', () => Effect.void),
				),

			emailChangeRecoveriesCascades
				.archiveByUser(
					{userId: id},
					{tx, extraData: {usersArchiveId: archiveId, archivedByRemoval: true}},
				)
				.pipe(
					// A User without an active recovery anchor has nothing to cascade
					Effect.catchTag('ArchiveNotFoundError', () => Effect.void),
				),

			trustedSourcesCascades
				.archiveByUser({userId: id}, {tx, extraData: {usersArchiveId: archiveId}})
				.pipe(
					// A User without trusted sources has nothing to cascade
					Effect.catchTag('ArchiveNotFoundError', () => Effect.void),
				),

			// The archived twins still reference users.id (rows may have been
			// written before their user's deletion or by the child archivals
			// above). Runs last so it sweeps everything, and pairs each row's
			// userId with usersArchiveId to preserve attribution
			tx
				.update(activitiesArchive)
				.set({usersArchiveId: archiveId, userId: null})
				.where(eq(activitiesArchive.userId, id)),

			tx
				.update(bansArchive)
				.set({usersArchiveId: archiveId, userId: null})
				.where(eq(bansArchive.userId, id)),

			tx
				.update(anonsArchive)
				.set({usersArchiveId: archiveId, userId: null})
				.where(eq(anonsArchive.userId, id)),

			tx
				.update(sessionsArchive)
				.set({usersArchiveId: archiveId, userId: null})
				.where(eq(sessionsArchive.userId, id)),

			tx
				.update(emailVerificationsArchive)
				.set({usersArchiveId: archiveId, userId: null})
				.where(eq(emailVerificationsArchive.userId, id)),

			/**
			 * The anchor archived by this removal is already linked; earlier
			 * archived anchors keep their state but join the same removal record.
			 */
			tx
				.update(emailChangeRecoveriesArchive)
				.set({usersArchiveId: archiveId, userId: null})
				.where(eq(emailChangeRecoveriesArchive.userId, id)),

			tx
				.update(trustedSourcesArchive)
				.set({usersArchiveId: archiveId, userId: null})
				.where(eq(trustedSourcesArchive.userId, id)),
		]
	},
})

/// RESTORE ///

/** The restored identity */
type RestoreInput = {
	archiveId: bigint
	email: string
}

type ActiveBan = typeof bans.$inferSelect

/** Moves a ban row onto the restored User as an active USER-scope ban. */
const attachBanToUser = (tx: Tx, userId: string, banId: string) =>
	tx.update(bans).set({scope: 'USER', userId, usersArchiveId: null}).where(eq(bans.id, banId))

/**
 * Merges two live ban rows. Caller holds both row locks and has captured `evaluatedAt`
 * after the lock wait, so one evaluation of liveness covers both rows. The
 * survivor keeps the later stored expiry or the penalty for the summed weight
 * at `evaluatedAt`, matching `extendMany`.
 */
const mergeActiveBans = (
	tx: Tx,
	userId: string,
	existingUserBan: ActiveBan,
	archivedUserBan: ActiveBan,
	evaluatedAt: Date,
) => {
	return tx
		.update(bans)
		.set({
			userId,
			usersArchiveId: null,
			activityIds: [...new Set([...existingUserBan.activityIds, ...archivedUserBan.activityIds])],
			activitiesArchiveIds: [
				...new Set([
					...existingUserBan.activitiesArchiveIds,
					...archivedUserBan.activitiesArchiveIds,
				]),
			],
			totalWeight: existingUserBan.totalWeight + archivedUserBan.totalWeight,
			expiresAt: mergedBanExpiresAt({
				firstExpiresAt: sql`${existingUserBan.expiresAt}`,
				secondExpiresAt: sql`${archivedUserBan.expiresAt}`,
				firstTotalWeight: sql`${existingUserBan.totalWeight}`,
				secondTotalWeight: sql`${archivedUserBan.totalWeight}`,
				evaluatedAt: sql`${evaluatedAt}`,
			}),
		})
		.where(eq(bans.id, existingUserBan.id))
		.returning({id: bans.id})
}

/**
 * Reconciles the two possible ban rows a restored User can carry: a pre-removal
 * USER ban and a ban earned while removed (ARCHIVED_USER). Locks both rows, then
 * captures one final evaluation time after that wait and returns it so the
 * restore op can share the same time with grant close and anchor re-arm;
 * liveness is classified once against that time and at most one live ban remains.
 */
export const reconcileRestoredUserBans = Effect.fn('reconcileRestoredUserBans')(function* (
	tx: Tx,
	userId: string,
	archiveId: bigint,
) {
	const removedUserBans = yield* tx
		.select()
		.from(bans)
		.where(and(eq(bans.usersArchiveId, archiveId), inArray(bans.scope, ['USER', 'ARCHIVED_USER'])))
		.orderBy(bans.id)
		.for('update')

	const evaluatedAt = yield* captureEvaluatedAt(tx)

	if (!removedUserBans.length) return {evaluatedAt}

	const existingUserBan = removedUserBans.find((ban) => ban.scope === 'USER')
	const archivedUserBan = removedUserBans.find((ban) => ban.scope === 'ARCHIVED_USER')

	const existingActive = existingUserBan ? isLiveAt(existingUserBan.expiresAt, evaluatedAt) : false

	const archivedActive = archivedUserBan ? isLiveAt(archivedUserBan.expiresAt, evaluatedAt) : false

	if (existingUserBan && archivedUserBan) {
		if (existingActive && archivedActive) {
			yield* mergeActiveBans(tx, userId, existingUserBan, archivedUserBan, evaluatedAt)

			/**
			 * Archive the merged-away row in its own pre-merge state: the survivor
			 * above carries the union, and the twin row is the provenance of the ban
			 * earned while removed. The archive call deletes the active row itself.
			 */
			yield* bansCascades.archive({id: archivedUserBan.id}, {tx})

			return {evaluatedAt}
		}

		if (archivedActive) {
			/** The removed-user ban is live; archive the expired pre-removal row without merging. */
			yield* bansCascades.archive({id: existingUserBan.id}, {tx})
			yield* attachBanToUser(tx, userId, archivedUserBan.id)

			return {evaluatedAt}
		}

		/** The pre-removal row survives; archive the removed-user ban without merging. */
		yield* attachBanToUser(tx, userId, existingUserBan.id)
		yield* bansCascades.archive({id: archivedUserBan.id}, {tx})

		return {evaluatedAt}
	}

	const remainingBan = archivedUserBan ?? existingUserBan

	if (remainingBan) yield* attachBanToUser(tx, userId, remainingBan.id)

	return {evaluatedAt}
})

/**
 * Restores the archived User and re-points its active rows. Bans earned while
 * removed become USER-scope and merge with any pre-removal ban. The restore op
 * re-arms the removal-archived recovery anchor as a final guarded insert after
 * closing the grant group.
 */
export const restore = createRestoreFn<
	RestoreInput,
	(typeof archiveTable)['$inferSelect'],
	typeof activeTable
>({
	selectFn: queries.archiveSelectByArchiveId,
	activeTable,
	archiveTable,
	toActiveRow: (archived, input) => ({
		id: archived.id,
		createdAt: archived.createdAt,
		updatedAt: sql`now()`,
		email: input.email,
		passwordHash: null,
		/** Advance past pre-removal credential proofs; restore’s own session uses this value. */
		authGeneration: archived.authGeneration + 1,
	}),
	cascades: (tx, [archived], input) => [
		tx
			.update(activities)
			.set({usersArchiveId: null, userId: archived.id})
			.where(eq(activities.usersArchiveId, input.archiveId)),
	],
})
