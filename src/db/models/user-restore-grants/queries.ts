import {and, eq, getColumns, isNull, sql} from 'drizzle-orm'

import {createPreparedQuery, createQueryFn} from '#/db/helpers/query-fns.ts'

import {RESTORE_CODE_EXPIRATION, RESTORE_RESEND_FLOOR, RESTORE_WINDOW} from './consts.ts'
import {activeTable, tableName} from './schemas.ts'
import * as V from './validations.ts'

/// PRIMITIVES ///

const labelPrefix = tableName

const grantCols = getColumns(activeTable)

const {
	id: grantId,
	usersArchiveId,
	kind,
	email,
	codeHash,
	codeExpiresAt,
	lastSentAt,
	windowExpiresAt,
	restoredAt,
	createdAt,
} = grantCols

const isWindowActive = sql<boolean>`${windowExpiresAt} > now()`

const isCodeActive = sql<boolean>`${codeExpiresAt} > now()`

const grantSelection = {...grantCols, isWindowActive, isCodeActive}

/// INSERT ///

/**
 * Inserts the current grant and, when the anchor was live, its anchor grant.
 * The row count varies (one or two), so the statement cannot be prepared; a
 * removal is the only caller. Both the code and the window start now in the
 * same statement, so the stored deadline is exact.
 */
export const insert = createQueryFn({
	vSchema: V.InsertMany,
	query: (qx, grants) =>
		qx
			.insert(activeTable)
			.values(
				grants.map((grant) => ({
					...grant,
					codeExpiresAt: sql`now() + ${RESTORE_CODE_EXPIRATION}::interval`,
					windowExpiresAt: sql`now() + ${RESTORE_WINDOW}::interval`,
				})),
			)
			.returning({id: grantId, kind, email, createdAt, windowExpiresAt}),
})

/// SELECT ///

/**
 * Resolves the public link handle to its grant, with SQL-derived active flags.
 * Includes `codeHash` because the caller verifies the code against it.
 */
export const select = createPreparedQuery({
	vSchema: V.Select,
	stmtFn: (qx) =>
		qx
			.select(grantSelection)
			.from(activeTable)
			.where(eq(grantId, sql.placeholder('id')))
			.limit(1)
			.prepare(`${labelPrefix}_select`),
})

/**
 * Locks the whole grant group for one removed User. A restore finds its
 * target by id and re-checks the generation and flags under this lock, so a
 * CURRENT and an ANCHOR restore cannot both commit.
 */
export const selectByUsersArchiveIdForUpdate = createPreparedQuery({
	vSchema: V.ByUsersArchiveId,
	stmtFn: (qx) =>
		qx
			.select(grantSelection)
			.from(activeTable)
			.where(eq(usersArchiveId, sql.placeholder('usersArchiveId')))
			.for('update')
			.prepare(`${labelPrefix}_select_by_users_archive_id_for_update`),
})

/// UPDATE ///

/**
 * Rotates a grant's code for a resend. The CAS on the code hash means
 * concurrent resends cannot both mail a code, the send floor serializes a
 * burst on one grant, and the new code expires at the earlier of its lifespan
 * and the stored window deadline.
 */
export const rotateCode = createPreparedQuery({
	vSchema: V.Rotate,
	stmtFn: (qx) =>
		qx
			.update(activeTable)
			.set({
				codeHash: sql.placeholder('nextCodeHash'),
				codeExpiresAt: sql`LEAST(now() + ${RESTORE_CODE_EXPIRATION}::interval, ${windowExpiresAt})`,
				lastSentAt: sql`now()`,
			})
			.where(
				and(
					eq(grantId, sql.placeholder('id')),
					eq(codeHash, sql.placeholder('codeHash')),
					sql`${lastSentAt} <= now() - ${RESTORE_RESEND_FLOOR}::interval`,
					sql`${windowExpiresAt} > now()`,
					isNull(restoredAt),
				),
			)
			.returning({id: grantId, kind, email, windowExpiresAt})
			.prepare(`${labelPrefix}_rotate_code`),
})

/**
 * Closes every grant of one removed User. The guards make an already
 * restored or expired group a zero-row update; zero rows means the restore
 * must roll back.
 */
export const markRestored = createPreparedQuery({
	vSchema: V.ByUsersArchiveId,
	stmtFn: (qx) =>
		qx
			.update(activeTable)
			.set({restoredAt: sql`now()`})
			.where(
				and(
					eq(usersArchiveId, sql.placeholder('usersArchiveId')),
					isNull(restoredAt),
					sql`${windowExpiresAt} > now()`,
				),
			)
			.returning({id: grantId})
			.prepare(`${labelPrefix}_mark_restored`),
})
