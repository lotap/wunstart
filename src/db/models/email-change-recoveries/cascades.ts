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

/**
 * Removes expired anchors for one address. Recovery and resend call this on
 * access, so a window that ends while nobody is looking is cleaned up by the
 * next request that names the address.
 */
export const archiveExpiredByAnchorEmail = createArchiveFn({
	selectFn: queries.selectExpiredByAnchorEmail,
	selectBy: 'anchorEmail',
	activeTable,
	archiveTable,
})

/// RESTORE ///

/** The restored user and the code hashed for the re-armed anchor before the transaction */
type RestoreInput = {
	usersArchiveId: bigint
	userId: string
	codeHash: string
}

/** The archived anchor columns a re-arm reads; `attempts` and `lastSentAt` reset with the new code */
type ArchivedAnchor = {
	id: string
	createdAt: Date
	anchorEmail: string
	windowExpiresAt: Date
}

/**
 * Re-arms the live anchor of a restored user on the old address. Runs only for
 * a restore through the CURRENT grant; restoring through the ANCHOR grant returns
 * the account to the old address and leaves the anchor archived.
 *
 * The new code is hashed before the transaction and delivered after it. The
 * archived anchor keeps its email and window, while the active row starts a
 * fresh code generation: attempts and the send floor reset with it.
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
		codeExpiresAt: sql`now() + ${RECOVERY_CODE_EXPIRATION}::interval`,
		windowExpiresAt: archived.windowExpiresAt,
		attempts: 0,
		lastSentAt: sql`now()`,
	}),
})
