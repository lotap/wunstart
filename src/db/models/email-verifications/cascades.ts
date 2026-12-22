import {and, eq, sql} from 'drizzle-orm'

import {createArchiveFn, createArchiveManyFn} from '#/db/helpers/archive-fns.ts'

import * as queries from './queries.ts'
import {activeTable, archiveTable} from './schemas.ts'

/**
 * Archives the verification row for the given id if it still holds the
 * passcodeHash the caller read.
 *
 * A concurrent new-code rotation changes the hash, so the guarded
 * select+delete find nothing and the freshly rotated row is never clobbered
 */
export const archiveWithPasscode = createArchiveFn({
	selectFn: queries.selectWithPasscode,
	activeTable,
	archiveTable,
	deleteGuard: ({passcodeHash}) => and(eq(activeTable.passcodeHash, passcodeHash)),
})

export const archiveByAnon = createArchiveFn({
	selectFn: queries.selectByAnon,
	selectBy: 'anonId',
	activeTable,
	archiveTable,
})

export const archiveByUser = createArchiveFn({
	selectFn: queries.selectByUser,
	selectBy: 'userId',
	activeTable,
	archiveTable,
})

export const archiveByEmail = createArchiveFn({
	selectFn: queries.selectByEmail,
	selectBy: 'email',
	activeTable,
	archiveTable,
})

/**
 * Archives one retention batch of expired active verification rows. The
 * archive twin drops the credential hash and expiry; the daily sweep removes
 * the active rows so expired intents do not accumulate.
 *
 * The delete re-checks the cutoff predicate: a concurrent
 * `rotateExpiringCodeByEmail` extends expiry and changes the hash, so the
 * guarded delete matches fewer rows, `ArchiveCountMismatchError` rolls back
 * the stale archive insert, and `runArchiveRetentionBatches` retries the batch.
 */
export const archiveManyExpiredByCutoff = createArchiveManyFn({
	selectFn: queries.selectExpiredByCutoff,
	activeTable,
	archiveTable,
	deleteGuard: ({cutoff}) => sql`${activeTable.expiresAt} < now() - ${cutoff}::interval`,
})
