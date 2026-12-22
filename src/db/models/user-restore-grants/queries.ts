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

/**
 * Expiry flags compare against `clock_timestamp()` (execution time), not
 * `now()` (transaction start), so a flag read after a lock wait reflects a
 * window or code boundary crossed during the wait.
 */
const isWindowActive = sql<boolean>`${windowExpiresAt} > clock_timestamp()`

const isCodeActive = sql<boolean>`${codeExpiresAt} > clock_timestamp()`

const grantSelection = {...grantCols, isWindowActive, isCodeActive}

/// INSERT ///

/** Inserts one or two grants, starting the code and window clocks at execution time. */
export const insert = createQueryFn({
	vSchema: V.InsertManyDistinctKinds,
	query: (qx, grants) =>
		qx
			.insert(activeTable)
			.values(
				grants.map((grant) => ({
					...grant,
					codeExpiresAt: sql`clock_timestamp() + ${RESTORE_CODE_EXPIRATION}::interval`,
					windowExpiresAt: sql`clock_timestamp() + ${RESTORE_WINDOW}::interval`,
					lastSentAt: sql`clock_timestamp()`,
				})),
			)
			.returning({id: grantId, kind, email, createdAt, windowExpiresAt}),
})

/// SELECT ///

/**
 * Resolves the public grant id, including the code hash and execution-clock active flags.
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
 * Locks one grant row without active flags before a guarded rotate/restore
 * close. The caller reads flags or runs the guarded mutation after any wait.
 */
export const lockForUpdate = createPreparedQuery({
	vSchema: V.Select,
	stmtFn: (qx) =>
		qx
			.select({id: grantId})
			.from(activeTable)
			.where(eq(grantId, sql.placeholder('id')))
			.limit(1)
			.for('update')
			.prepare(`${labelPrefix}_lock_for_update`),
})

/**
 * Locks one removed User’s grant group and returns raw columns, without active
 * flags: the lock may wait, so callers read execution-clock flags from a fresh
 * post-lock select.
 */
export const selectByUsersArchiveIdForUpdate = createPreparedQuery({
	vSchema: V.ByUsersArchiveId,
	stmtFn: (qx) =>
		qx
			.select(grantCols)
			.from(activeTable)
			.where(eq(usersArchiveId, sql.placeholder('usersArchiveId')))
			.for('update')
			.prepare(`${labelPrefix}_select_by_users_archive_id_for_update`),
})

/// UPDATE ///

/**
 * Rotates the code; the CAS, execution-clock send floor and window guard, and
 * `restoredAt IS NULL` guard serialize resends. Caller must first hold the row
 * lock from {@link lockForUpdate} in the same transaction so the guards run
 * after any wait.
 */
export const rotateCode = createPreparedQuery({
	vSchema: V.Rotate,
	stmtFn: (qx) =>
		qx
			.update(activeTable)
			.set({
				codeHash: sql.placeholder('nextCodeHash'),
				codeExpiresAt: sql`LEAST(clock_timestamp() + ${RESTORE_CODE_EXPIRATION}::interval, ${windowExpiresAt})`,
				lastSentAt: sql`clock_timestamp()`,
			})
			.where(
				and(
					eq(grantId, sql.placeholder('id')),
					eq(codeHash, sql.placeholder('codeHash')),
					sql`${lastSentAt} <= clock_timestamp() - ${RESTORE_RESEND_FLOOR}::interval`,
					isWindowActive,
					isNull(restoredAt),
				),
			)
			.returning({id: grantId, kind, email, createdAt, windowExpiresAt})
			.prepare(`${labelPrefix}_rotate_code`),
})

/**
 * Closes the grant group with execution-clock guards for the window and the
 * verified target grant’s code. Caller must already hold the grant group locks
 * from {@link selectByUsersArchiveIdForUpdate} for the whole restore
 * transaction, so the update does not wait on rows it guards. Sibling grants
 * in the group are closed even if their own code expired (a resend can rotate
 * one grant independently), but the target must be in the returned rows:
 * otherwise the restore classifies the target’s expired window/code and rolls
 * back, so no expired code is redeemed.
 */
export const markRestored = createPreparedQuery({
	vSchema: V.MarkRestored,
	stmtFn: (qx) =>
		qx
			.update(activeTable)
			.set({restoredAt: sql`clock_timestamp()`})
			.where(
				and(
					eq(usersArchiveId, sql.placeholder('usersArchiveId')),
					isNull(restoredAt),
					isWindowActive,
					sql`(${grantId} <> ${sql.placeholder('targetId')}::uuid OR ${isCodeActive})`,
				),
			)
			.returning({id: grantId})
			.prepare(`${labelPrefix}_mark_restored`),
})

/// DELETE ///

/** Deletes up to `limit` grants past the retention cutoff. */
export const deleteByCutoff = createPreparedQuery({
	vSchema: V.ByCutoff,
	stmtFn: (qx) =>
		qx
			.delete(activeTable)
			.where(
				sql`${grantId} IN (
					SELECT ${grantId} FROM ${activeTable}
					WHERE ${windowExpiresAt} < now() - ${sql.placeholder('cutoff')}::interval
					LIMIT ${sql.placeholder('limit')}
				)`,
			)
			.returning({id: grantId})
			.prepare(`${labelPrefix}_delete_by_cutoff`),
})
