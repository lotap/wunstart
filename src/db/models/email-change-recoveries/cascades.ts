import {sql} from 'drizzle-orm'

import {createArchiveFn} from '#/db/helpers/archive-fns.ts'
import {createRestoreFn} from '#/db/helpers/restore-fns.ts'

import {RECOVERY_CODE_EXPIRATION} from './consts.ts'
import * as queries from './queries.ts'
import {activeTable, archiveTable} from './schemas.ts'

export const archive = createArchiveFn({
	selectFn: queries.select,
	activeTable,
	archiveTable,
})

export const archiveByUser = createArchiveFn({
	selectFn: queries.selectByUser,
	selectBy: 'userId',
	activeTable,
	archiveTable,
})

/** Lazily archives expired anchors for one address. */
export const archiveExpiredByAnchorEmail = createArchiveFn({
	selectFn: queries.selectExpiredByAnchorEmail,
	selectBy: 'anchorEmail',
	activeTable,
	archiveTable,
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

/** Re-arms a live anchor after a CURRENT restore; the code is hashed before the transaction. */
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
		codeExpiresAt: sql`LEAST(now() + ${RECOVERY_CODE_EXPIRATION}::interval, ${archived.windowExpiresAt})`,
		windowExpiresAt: archived.windowExpiresAt,
		attempts: 0,
		lastSentAt: sql`now()`,
	}),
})
