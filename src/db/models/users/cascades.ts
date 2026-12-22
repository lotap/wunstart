import {and, eq, inArray, sql} from 'drizzle-orm'
import {Effect} from 'effect'

import {createArchiveFn} from '#/db/helpers/archive-fns.ts'
import {createRestoreFn} from '#/db/helpers/restore-fns.ts'
import type {Tx} from '#/db/helpers/types.ts'
import {
	activeTable as activities,
	archiveTable as activitiesArchive,
} from '#/db/models/activities/schemas.ts'
import {archiveTable as anonsArchive} from '#/db/models/anons/schemas.ts'
import * as bansCascades from '#/db/models/bans/cascades.ts'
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

/** The restored identity and the anchor code hashed before the transaction */
type RestoreInput = {
	archiveId: bigint
	email: string
	/** `null` when the restore did not use the CURRENT grant or no anchor was live */
	anchorCodeHash: string | null
}

type ActiveBan = typeof bans.$inferSelect

/** Moves a ban row onto the restored User as an active USER-scope ban. */
const attachBanToUser = (tx: Tx, userId: string, banId: string) =>
	tx.update(bans).set({scope: 'USER', userId, usersArchiveId: null}).where(eq(bans.id, banId))

/**
 * Merges two live ban rows only while both are still unexpired at statement
 * execution time. Returns the surviving row when the merge matched, or no row
 * when either expiry crossed since the caller’s flag read.
 */
const mergeActiveBans = (
	tx: Tx,
	userId: string,
	existingUserBan: ActiveBan,
	archivedUserBan: ActiveBan,
) => {
	const expiresAt = [existingUserBan.expiresAt, archivedUserBan.expiresAt]
		.filter((value): value is Date => value !== null)
		.reduce<Date | null>(
			(latest, value) => (latest === null || value > latest ? value : latest),
			null,
		)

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
			expiresAt,
		})
		.where(
			and(
				eq(bans.id, existingUserBan.id),
				sql`${bans.expiresAt} >= clock_timestamp()`,
				sql`EXISTS (
					SELECT 1
					FROM ${bans} AS sibling
					WHERE sibling.id = ${archivedUserBan.id}
						AND sibling.expires_at >= clock_timestamp()
				)`,
			),
		)
		.returning({id: bans.id})
}

/**
 * Reconciles the two possible ban rows a restored User can carry: a pre-removal
 * USER ban and a ban earned while removed (ARCHIVED_USER). Both rows are locked
 * before active flags are re-read with execution time; at most one live ban
 * remains.
 */
const reconcileRestoredUserBans = (tx: Tx, userId: string, archiveId: bigint) =>
	Effect.gen(function* () {
		const removedUserBans = yield* tx
			.select()
			.from(bans)
			.where(
				and(eq(bans.usersArchiveId, archiveId), inArray(bans.scope, ['USER', 'ARCHIVED_USER'])),
			)
			.for('update')

		if (!removedUserBans.length) return

		const existingUserBan = removedUserBans.find((ban) => ban.scope === 'USER')
		const archivedUserBan = removedUserBans.find((ban) => ban.scope === 'ARCHIVED_USER')
		const removedBanIds = removedUserBans.map((ban) => ban.id)

		/**
		 * Re-evaluate active status after the lock wait with execution time on
		 * each pass. The both-active merge update guards both expiries again at
		 * statement time; if either crossed its deadline between this read and
		 * the write, the update returns no row and the second pass reclassifies,
		 * so an expired ban never contributes weight or evidence to a live one.
		 */
		for (let pass = 0; pass < 2; pass += 1) {
			const activeBanRows = yield* tx
				.select({id: bans.id})
				.from(bans)
				.where(and(inArray(bans.id, removedBanIds), sql`${bans.expiresAt} >= clock_timestamp()`))

			const activeBanIds = new Set(activeBanRows.map((row) => row.id))
			const existingActive = existingUserBan ? activeBanIds.has(existingUserBan.id) : false
			const archivedActive = archivedUserBan ? activeBanIds.has(archivedUserBan.id) : false

			if (existingUserBan && archivedUserBan) {
				if (existingActive && archivedActive) {
					const [merged] = yield* mergeActiveBans(tx, userId, existingUserBan, archivedUserBan)

					if (!merged) continue

					/**
					 * Archive the merged-away row in its own pre-merge state: the survivor
					 * above carries the union, and the twin row is the provenance of the ban
					 * earned while removed. The archive call deletes the active row itself.
					 */
					yield* bansCascades.archive({id: archivedUserBan.id}, {tx})

					return
				}

				if (archivedActive) {
					/** The removed-user ban is live; archive the expired pre-removal row without merging. */
					yield* bansCascades.archive({id: existingUserBan.id}, {tx})
					yield* attachBanToUser(tx, userId, archivedUserBan.id)

					return
				}

				/** The pre-removal row survives; archive the removed-user ban without merging. */
				yield* attachBanToUser(tx, userId, existingUserBan.id)
				yield* bansCascades.archive({id: archivedUserBan.id}, {tx})

				return
			}

			const remainingBan = archivedUserBan ?? existingUserBan

			if (remainingBan) yield* attachBanToUser(tx, userId, remainingBan.id)

			return
		}

		return yield* Effect.die(new Error('Problem reconciling restored user bans'))
	})

/**
 * Restores the archived User and re-points its active rows. Bans earned while
 * removed become USER-scope and merge with any pre-removal ban. The CURRENT
 * grant re-arms a live anchor; the caller closes the grant group afterward.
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

		reconcileRestoredUserBans(tx, archived.id, input.archiveId),

		/** Only CURRENT restores with a live anchor supply a code hash. */
		input.anchorCodeHash === null
			? Effect.void
			: emailChangeRecoveriesCascades
					.restoreByUsersArchiveId(
						{
							usersArchiveId: input.archiveId,
							userId: archived.id,
							codeHash: input.anchorCodeHash,
						},
						{tx},
					)
					// The anchor's window can close between the notice and the restore;
					// a restore without a live anchor is still a complete restore.
					.pipe(Effect.catchTag('RestoreNotFoundError', () => Effect.void)),
	],
})
