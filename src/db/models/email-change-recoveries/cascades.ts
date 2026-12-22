import {inArray, sql} from 'drizzle-orm'

import {createArchiveFn, createArchiveManyFn} from '#/db/helpers/archive-fns.ts'
import {createRestoreFn} from '#/db/helpers/restore-fns.ts'

import {RECOVERY_CODE_EXPIRATION} from './consts.ts'
import * as queries from './queries.ts'
import {activeTable, archiveTable} from './schemas.ts'

export const archive = createArchiveFn({
	selectFn: queries.select,
	activeTable,
	archiveTable,
})

/**
 * Archives a verified anchor only while its window and code are still active
 * at the delete statement’s execution time. Later archive/passcode work can
 * wait on row locks past expiry; the guarded delete then matches fewer rows,
 * raises `ArchiveCountMismatchError`, and rolls the revert transaction back.
 */
export const archiveVerified = createArchiveFn({
	selectFn: queries.select,
	activeTable,
	archiveTable,
	deleteGuard: () =>
		sql`${activeTable.windowExpiresAt} > clock_timestamp() AND ${activeTable.codeExpiresAt} > clock_timestamp()`,
})

export const archiveByUser = createArchiveFn({
	selectFn: queries.selectByUserForUpdate,
	selectBy: 'userId',
	activeTable,
	archiveTable,
})

/**
 * Archives one retention batch of expired active anchors. The archive insert
 * copies the row, then the cascade nulls `anchorEmail` on those archive rows
 * inside the same transaction so the old address never survives the sweep.
 * `createArchiveManyFn` keeps rows and archive ids index-aligned.
 */
export const archiveManyExpiredByCutoff = createArchiveManyFn({
	selectFn: queries.selectExpiredByCutoff,
	activeTable,
	archiveTable,
	cascades: (tx, _rows, archiveIds) => [
		tx
			.update(archiveTable)
			.set({anchorEmail: null})
			.where(inArray(archiveTable.archiveId, archiveIds)),
	],
})

/// RESTORE ///

type RestoreInput = {
	usersArchiveId: bigint
	userId: string
	codeHash: string
}

type ArchivedAnchor = {
	id: string
	createdAt: Date
	anchorEmail: string
	windowExpiresAt: Date
}

/**
 * Re-arms a live anchor after a CURRENT restore; the code is hashed before the
 * transaction. `updatedAt` stays on transaction time; the code expiry and resend
 * floor anchor use execution time.
 */
export const restoreByUsersArchiveId = createRestoreFn<
	RestoreInput,
	ArchivedAnchor,
	typeof activeTable
>({
	selectFn: queries.archiveSelectLiveByUsersArchiveId,
	activeTable,
	archiveTable,
	toActiveRow: (archived, input) => ({
		id: archived.id,
		createdAt: archived.createdAt,
		updatedAt: sql`now()`,
		userId: input.userId,
		anchorEmail: archived.anchorEmail,
		codeHash: input.codeHash,
		codeExpiresAt: sql`LEAST(clock_timestamp() + ${RECOVERY_CODE_EXPIRATION}::interval, ${archived.windowExpiresAt})`,
		windowExpiresAt: archived.windowExpiresAt,
		attempts: 0,
		lastSentAt: sql`clock_timestamp()`,
	}),
})
