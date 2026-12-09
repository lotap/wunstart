import {and, eq, getColumns, isNotNull, sql} from 'drizzle-orm'

import {createPreparedQuery} from '#/db/helpers/query-fns.ts'

import {RECOVERY_CODE_EXPIRATION, RECOVERY_RESEND_FLOOR, RECOVERY_WINDOW} from './consts.ts'
import {activeTable, archiveTable, tableName} from './schemas.ts'
import * as V from './validations.ts'

/// PRIMITIVES ///

const labelPrefix = tableName

const withCodeCols = getColumns(activeTable)

const {codeHash, ...nonsensitiveCols} = withCodeCols

const {id, anchorEmail, windowExpiresAt, lastSentAt} = nonsensitiveCols

const windowActive = sql<boolean>`${windowExpiresAt} > now()`

const codeActive = sql<boolean>`${activeTable.codeExpiresAt} > now()`

/// INSERT ///

export const insert = createPreparedQuery({
	vSchema: V.Insert,
	stmtFn: (qx) =>
		qx
			.insert(activeTable)
			.values({
				userId: sql.placeholder('userId'),
				anchorEmail: sql.placeholder('anchorEmail'),
				codeHash: sql.placeholder('codeHash'),
				codeExpiresAt: sql`now() + ${RECOVERY_CODE_EXPIRATION}::interval`,
				windowExpiresAt: sql`now() + ${RECOVERY_WINDOW}::interval`,
			})
			.returning({id, anchorEmail, windowExpiresAt})
			.prepare(`${labelPrefix}_insert`),
})

/// SELECT ///

export const select = createPreparedQuery({
	vSchema: V.Select,
	stmtFn: (qx) =>
		qx
			.select(nonsensitiveCols)
			.from(activeTable)
			.where(eq(id, sql.placeholder('id')))
			.limit(1)
			.prepare(`${labelPrefix}_select`),
})

/**
 * The single anchor row for a User, with a SQL-derived active flag so the
 * caller never compares its clock with the database’s.
 */
export const selectByUser = createPreparedQuery({
	vSchema: V.ByUser,
	stmtFn: (qx) =>
		qx
			.select({...nonsensitiveCols, isWindowActive: windowActive})
			.from(activeTable)
			.where(eq(nonsensitiveCols.userId, sql.placeholder('userId')))
			.limit(1)
			.prepare(`${labelPrefix}_select_by_user`),
})

/**
 * Every anchor for the submitted address, including `codeHash`, because the
 * recovery op verifies the code against it. More than one row means the address
 * was re-registered during another account’s window; the caller fails safe
 * instead of guessing which account the code belongs to.
 */
export const selectByAnchorEmail = createPreparedQuery({
	vSchema: V.ByAnchorEmail,
	stmtFn: (qx) =>
		qx
			.select({
				...withCodeCols,
				isWindowActive: windowActive,
				isCodeActive: codeActive,
			})
			.from(activeTable)
			.where(sql`lower(${anchorEmail}) = lower(${sql.placeholder('anchorEmail')})`)
			.prepare(`${labelPrefix}_select_by_anchor_email`),
})

/** Expired anchors are archived lazily by the next recovery or resend access. */
export const selectExpiredByAnchorEmail = createPreparedQuery({
	vSchema: V.ByAnchorEmail,
	stmtFn: (qx) =>
		qx
			.select(nonsensitiveCols)
			.from(activeTable)
			.where(
				and(
					sql`lower(${anchorEmail}) = lower(${sql.placeholder('anchorEmail')})`,
					sql`${windowExpiresAt} <= now()`,
				),
			)
			.prepare(`${labelPrefix}_select_expired_by_anchor_email`),
})

/**
 * Locks and re-reads the verified anchor generation inside the revert
 * transaction. Expiry is re-checked in SQL so a code that crossed its two-hour
 * boundary while the caller waited cannot be redeemed.
 */
export const selectFromUnexpiredWithCodeForUpdate = createPreparedQuery({
	vSchema: V.WithCode,
	stmtFn: (qx) =>
		qx
			.select()
			.from(activeTable)
			.where(
				and(
					eq(id, sql.placeholder('id')),
					eq(codeHash, sql.placeholder('codeHash')),
					codeActive,
					windowActive,
				),
			)
			.limit(1)
			.for('update')
			.prepare(`${labelPrefix}_select_from_unexpired_with_code_for_update`),
})

/// UPDATE ///

/**
 * Rotates the code for a resend. The CAS on the code hash means concurrent
 * resends cannot both mail a code, the window guard keeps the 15-day deadline
 * absolute, and the send floor serializes a burst on one anchor.
 */
export const rotateCode = createPreparedQuery({
	vSchema: V.Rotate,
	stmtFn: (qx) =>
		qx
			.update(activeTable)
			.set({
				codeHash: sql.placeholder('nextCodeHash'),
				codeExpiresAt: sql`now() + ${RECOVERY_CODE_EXPIRATION}::interval`,
				attempts: 0,
				lastSentAt: sql`now()`,
			})
			.where(
				and(
					eq(id, sql.placeholder('id')),
					eq(codeHash, sql.placeholder('codeHash')),
					windowActive,
					sql`${lastSentAt} <= now() - ${RECOVERY_RESEND_FLOOR}::interval`,
				),
			)
			.returning({id, anchorEmail, windowExpiresAt})
			.prepare(`${labelPrefix}_rotate_code`),
})

/**
 * Reserves a verification attempt before the Argon2 comparison. The row guards
 * restrict the increment to the same unexpired code generation, so a concurrent
 * resend or the transaction’s burn cannot be overwritten. There is no max: a
 * wrong guess is audited but never retires the anchor.
 */
export const incrementAttempts = createPreparedQuery({
	vSchema: V.WithCode,
	stmtFn: (qx) =>
		qx
			.update(activeTable)
			.set({attempts: sql`${activeTable.attempts} + 1`})
			.where(
				and(
					eq(id, sql.placeholder('id')),
					eq(codeHash, sql.placeholder('codeHash')),
					codeActive,
					windowActive,
				),
			)
			.returning({attempts: activeTable.attempts})
			.prepare(`${labelPrefix}_increment_attempts`),
})

/// ARCHIVE ///

/**
 * The live archived anchor for a restore grant's user. A restore re-arms it on
 * the old address only while its own window is still open; an anchor whose
 * window closed at any point during the removal stays archived.
 *
 * The projection asserts the non-null side of the two PII columns the active
 * anchor requires: the query filters both, and `window_expires_at > now()`
 * excludes a null window a second time.
 */
export const archiveSelectLiveByUsersArchiveId = createPreparedQuery({
	vSchema: V.ByUsersArchiveId,
	stmtFn: (qx) =>
		qx
			.select({
				id: archiveTable.id,
				createdAt: archiveTable.createdAt,
				anchorEmail: sql<string>`${archiveTable.anchorEmail}`.as('anchor_email'),
				windowExpiresAt: sql<Date>`${archiveTable.windowExpiresAt}`.as('window_expires_at'),
			})
			.from(archiveTable)
			.where(
				and(
					eq(archiveTable.usersArchiveId, sql.placeholder('usersArchiveId')),
					isNotNull(archiveTable.anchorEmail),
					isNotNull(archiveTable.windowExpiresAt),
					sql`${archiveTable.windowExpiresAt} > now()`,
				),
			)
			.limit(1)
			.prepare(`${labelPrefix}_archive_select_live_by_users_archive_id`),
})
