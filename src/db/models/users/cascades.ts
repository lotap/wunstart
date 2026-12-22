import {and, eq, inArray, sql} from 'drizzle-orm'
import {Effect} from 'effect'

import {createArchiveFn} from '#/db/helpers/archive-fns.ts'
import {createRestoreFn} from '#/db/helpers/restore-fns.ts'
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

		/**
		 * A restored User must end up with at most one USER-scope ban. A pre-removal
		 * ban keeps USER scope, while a ban earned during removal is ARCHIVED_USER;
		 * both can exist, and the unique constraint would reject converting both to
		 * the same live user target.
		 */
		Effect.gen(function* () {
			const removedUserBans = yield* tx
				.select()
				.from(bans)
				.where(
					and(
						eq(bans.usersArchiveId, input.archiveId),
						inArray(bans.scope, ['USER', 'ARCHIVED_USER']),
					),
				)
				.for('update')

			/**
			 * Re-evaluate active status after the lock wait with execution time on
			 * each pass. The both-active merge update guards both expiries again at
			 * statement time; if either crossed its deadline between this read and
			 * the write, the update returns no row and the second pass reclassifies,
			 * so an expired ban never contributes weight or evidence to a live one.
			 */
			for (let pass = 0; pass < 2; pass += 1) {
				const activeBanIds = new Set<string>()
				const removedBanIds = removedUserBans.map((ban) => ban.id)

				if (removedBanIds.length) {
					const activeFlags = yield* tx
						.select({
							id: bans.id,
							isActive: sql<boolean>`${bans.expiresAt} >= clock_timestamp()`,
						})
						.from(bans)
						.where(inArray(bans.id, removedBanIds))

					for (const row of activeFlags) if (row.isActive) activeBanIds.add(row.id)
				}

				const existingUserBan = removedUserBans.find((ban) => ban.scope === 'USER')
				const archivedUserBan = removedUserBans.find((ban) => ban.scope === 'ARCHIVED_USER')
				const existingActive = existingUserBan ? activeBanIds.has(existingUserBan.id) : false
				const archivedActive = archivedUserBan ? activeBanIds.has(archivedUserBan.id) : false

				if (existingUserBan && archivedUserBan) {
					if (existingActive && archivedActive) {
						/** Two live bans merge when the guarded update still sees both live. */
						const expiresAt = [existingUserBan.expiresAt, archivedUserBan.expiresAt]
							.filter((value): value is Date => value !== null)
							.reduce<Date | null>(
								(latest, value) => (latest === null || value > latest ? value : latest),
								null,
							)

						const [merged] = yield* tx
							.update(bans)
							.set({
								userId: archived.id,
								usersArchiveId: null,
								activityIds: [
									...new Set([...existingUserBan.activityIds, ...archivedUserBan.activityIds]),
								],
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

						if (!merged) continue

						/**
						 * Archive the merged-away row in its own pre-merge state: the survivor
						 * above carries the union, and the twin row is the provenance of the ban
						 * earned while removed. The archive call deletes the active row itself.
						 */
						yield* bansCascades.archive({id: archivedUserBan.id}, {tx})
					} else if (existingActive) {
						/** Keep the live pre-removal ban unchanged; archive the expired removed-user ban without merging. */
						yield* tx
							.update(bans)
							.set({userId: archived.id, usersArchiveId: null})
							.where(eq(bans.id, existingUserBan.id))
						yield* bansCascades.archive({id: archivedUserBan.id}, {tx})
					} else if (archivedActive) {
						/** The removed-user ban is the live one; archive the expired pre-removal row without merging. */
						yield* bansCascades.archive({id: existingUserBan.id}, {tx})
						yield* tx
							.update(bans)
							.set({
								scope: 'USER',
								userId: archived.id,
								usersArchiveId: null,
							})
							.where(eq(bans.id, archivedUserBan.id))
					} else {
						/** Both expired: keep the pre-removal row attached, archive the removed-user twin. */
						yield* tx
							.update(bans)
							.set({userId: archived.id, usersArchiveId: null})
							.where(eq(bans.id, existingUserBan.id))
						yield* bansCascades.archive({id: archivedUserBan.id}, {tx})
					}

					return
				}

				if (archivedUserBan) {
					/** Convert the ban earned while the account was removed to the live USER scope. */
					yield* tx
						.update(bans)
						.set({
							scope: 'USER',
							userId: archived.id,
							usersArchiveId: null,
						})
						.where(eq(bans.id, archivedUserBan.id))

					return
				}

				if (existingUserBan) {
					/** Restore the pre-removal ban to the live user. */
					yield* tx
						.update(bans)
						.set({userId: archived.id, usersArchiveId: null})
						.where(eq(bans.id, existingUserBan.id))
				}

				return
			}

			return yield* Effect.die(new Error('Problem reconciling restored user bans'))
		}),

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
