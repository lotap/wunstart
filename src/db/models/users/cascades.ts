import {eq, sql} from 'drizzle-orm'
import {Effect} from 'effect'

import {createArchiveFn} from '#/db/helpers/archive-fns.ts'
import {createRestoreFn} from '#/db/helpers/restore-fns.ts'
import {
	activeTable as activities,
	archiveTable as activitiesArchive,
} from '#/db/models/activities/schemas.ts'
import {archiveTable as anonsArchive} from '#/db/models/anons/schemas.ts'
import {activeTable as bans, archiveTable as bansArchive} from '#/db/models/bans/schemas.ts'
import * as emailChangeRecoveriesCascades from '#/db/models/email-change-recoveries/cascades.ts'
import {archiveTable as emailChangeRecoveriesArchive} from '#/db/models/email-change-recoveries/schemas.ts'
import * as emailVerificationsCascades from '#/db/models/email-verifications/cascades.ts'
import {archiveTable as emailVerificationsArchive} from '#/db/models/email-verifications/schemas.ts'
import * as sessionsCascades from '#/db/models/sessions/cascades.ts'
import {archiveTable as sessionsArchive} from '#/db/models/sessions/schemas.ts'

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
				.archiveByUser({userId: id}, {tx, extraData: {usersArchiveId: archiveId}})
				.pipe(
					// A User without an active recovery anchor has nothing to cascade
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

			tx
				.update(emailChangeRecoveriesArchive)
				.set({usersArchiveId: archiveId, userId: null})
				.where(eq(emailChangeRecoveriesArchive.userId, id)),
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
 * Re-inserts a removed User and re-points the active rows that the archive
 * cascade had redirected at `usersArchiveId`.
 *
 * The restored row reuses the archived id and creation time but takes the
 * grant's email, has no password, and starts at identity generation
 * zero. Activities and bans come back to `userId` in place; their archive twins
 * stay archived, because those rows are history, not the User's live state.
 * Sessions, verification codes and the archived anchor also stay archived.
 *
 * When the restore used the CURRENT grant and the archived anchor is still
 * inside its window, the anchor is re-armed with a fresh code delivered after
 * the transaction. Restoring through the ANCHOR grant does not re-arm it.
 *
 * App models that opt into removal recovery restore after this one in the same
 * transaction, keyed by `usersArchiveId`, then the caller closes the grant
 * group. There is no registry; the restore op imports them.
 */
export const restore = createRestoreFn<
	RestoreInput,
	(typeof archiveTable)['$inferSelect'],
	typeof activeTable
>({
	selectFn: queries.archiveSelect,
	activeTable,
	archiveTable,
	toActiveRow: (archived, input) => ({
		id: archived.id,
		createdAt: archived.createdAt,
		updatedAt: sql`now()`,
		email: input.email,
		passwordHash: null,
		sessionGeneration: 0,
	}),
	cascades: (tx, [archived], input) => [
		tx
			.update(activities)
			.set({usersArchiveId: null, userId: archived.id})
			.where(eq(activities.usersArchiveId, input.archiveId)),

		tx
			.update(bans)
			.set({usersArchiveId: null, userId: archived.id})
			.where(eq(bans.usersArchiveId, input.archiveId)),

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
