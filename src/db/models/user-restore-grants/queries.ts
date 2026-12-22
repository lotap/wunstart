import {and, eq, getColumns, isNull, sql} from 'drizzle-orm'

import {createPreparedQuery, evaluatedAtParameter} from '#/db/helpers/query-fns.ts'

import {RESTORE_CODE_EXPIRATION, RESTORE_RESEND_FLOOR} from './consts.ts'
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

/// SELECT ///

/**
 * Resolves the public grant id, including the code hash and raw timestamps for
 * comparison against the caller’s captured evaluation time.
 */
export const select = createPreparedQuery({
	vSchema: V.Select,
	stmtFn: (qx) =>
		qx
			.select(grantCols)
			.from(activeTable)
			.where(eq(grantId, sql.placeholder('id')))
			.limit(1)
			.prepare(`${labelPrefix}_select`),
})

/**
 * Locks one grant row before a guarded rotate/restore close. The caller
 * captures its evaluation time after this lock and passes it to the mutation.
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
 * Locks one removed User’s grant group and returns raw columns, without derived
 * flags: callers capture the evaluation time after this lock returns.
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
 * Rotates the code; the CAS, send floor and window guard, and `restoredAt IS
 * NULL` guard serialize resends. Caller must first hold the row lock from
 * {@link lockForUpdate} in the same transaction so the guards run after any
 * wait. The send floor, window guard, new code expiry, and `lastSentAt` all
 * use one post-lock statement snapshot instead of separate clock reads.
 */
export const rotateCode = createPreparedQuery({
	vSchema: V.Rotate,
	stmtFn: (qx) => {
		const evaluatedAt = evaluatedAtParameter()

		return qx
			.update(activeTable)
			.set({
				codeHash: sql.placeholder('nextCodeHash'),
				codeExpiresAt: sql`LEAST(${evaluatedAt} + ${RESTORE_CODE_EXPIRATION}::interval, ${windowExpiresAt})`,
				lastSentAt: evaluatedAt,
			})
			.where(
				and(
					eq(grantId, sql.placeholder('id')),
					eq(codeHash, sql.placeholder('codeHash')),
					sql`${lastSentAt} <= ${evaluatedAt} - ${RESTORE_RESEND_FLOOR}::interval`,
					sql`${windowExpiresAt} > ${evaluatedAt}`,
					isNull(restoredAt),
				),
			)
			.returning({id: grantId, kind, email, createdAt, windowExpiresAt})
			.prepare(`${labelPrefix}_rotate_code`)
	},
})

/**
 * Closes the grant group with window and target-code guards. Caller must
 * already hold the grant group locks from
 * {@link selectByUsersArchiveIdForUpdate} for the whole restore transaction,
 * so the update does not wait on rows it guards. Sibling grants in the group
 * are closed even if their own code expired (a resend can rotate one grant
 * independently), but the target must be in the returned rows: otherwise the
 * restore classifies the target’s expired window/code and rolls back, so no
 * expired code is redeemed. One statement snapshot fixes `restoredAt` and both
 * guards for the whole statement.
 */
export const markRestored = createPreparedQuery({
	vSchema: V.MarkRestored,
	stmtFn: (qx) => {
		const evaluatedAt = evaluatedAtParameter()

		return qx
			.update(activeTable)
			.set({restoredAt: evaluatedAt})
			.where(
				and(
					eq(usersArchiveId, sql.placeholder('usersArchiveId')),
					isNull(restoredAt),
					sql`${windowExpiresAt} > ${evaluatedAt}`,
					sql`(${grantId} <> ${sql.placeholder('targetId')}::uuid OR ${codeExpiresAt} > ${evaluatedAt})`,
				),
			)
			.returning({id: grantId})
			.prepare(`${labelPrefix}_mark_restored`)
	},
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
