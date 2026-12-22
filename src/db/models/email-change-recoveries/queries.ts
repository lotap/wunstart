import {and, asc, desc, eq, getColumns, isNotNull, sql} from 'drizzle-orm'

import {createPreparedQuery, createQueryFn} from '#/db/helpers/query-fns.ts'

import {RECOVERY_CODE_EXPIRATION, RECOVERY_RESEND_FLOOR, RECOVERY_WINDOW} from './consts.ts'
import {activeTable, archiveTable, tableName} from './schemas.ts'
import * as V from './validations.ts'

/// PRIMITIVES ///

const labelPrefix = tableName

const withCodeCols = getColumns(activeTable)

const {codeHash, ...nonsensitiveCols} = withCodeCols

const {id, anchorEmail, windowExpiresAt, lastSentAt} = nonsensitiveCols

const isWindowActive = sql<boolean>`${windowExpiresAt} > now()`

const isCodeActive = sql<boolean>`${activeTable.codeExpiresAt} > now()`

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
				codeExpiresAt: sql`LEAST(now() + ${RECOVERY_CODE_EXPIRATION}::interval, now() + ${RECOVERY_WINDOW}::interval)`,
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
			.select({...nonsensitiveCols, isWindowActive})
			.from(activeTable)
			.where(eq(nonsensitiveCols.userId, sql.placeholder('userId')))
			.limit(1)
			.prepare(`${labelPrefix}_select_by_user`),
})

/**
 * Every anchor for the submitted address, including `codeHash`, because the
 * recovery op verifies the code against it. Active and expired rows are
 * returned; callers filter `isWindowActive` and fail safe when more than one
 * active row exists, meaning the address was re-registered during another
 * account’s window.
 */
export const selectByAnchorEmail = createPreparedQuery({
	vSchema: V.ByAnchorEmail,
	stmtFn: (qx) =>
		qx
			.select({
				...withCodeCols,
				isWindowActive,
				isCodeActive,
			})
			.from(activeTable)
			.where(sql`lower(${anchorEmail}) = lower(${sql.placeholder('anchorEmail')})`)
			.prepare(`${labelPrefix}_select_by_anchor_email`),
})

/**
 * Serializes anchor creation/change with recovery and resend for one address.
 * The lock is held until the transaction ends, so the authoritative
 * `selectByAnchorEmail` count cannot race a concurrent anchor insert or clear.
 * Every writer that creates or alters a live anchor takes the same lock.
 */
export const lockAnchorEmail = createQueryFn({
	vSchema: V.ByAnchorEmail,
	query: (qx, input) =>
		qx.execute(sql`select pg_advisory_xact_lock(hashtextextended(lower(${input.anchorEmail}), 0))`),
})

/**
 * Active anchors whose recovery window closed before the retention cutoff,
 * oldest first and capped at `limit`. The retention job archives each batch
 * with `anchorEmail` erased and deletes the active rows.
 */
export const selectExpiredByCutoff = createPreparedQuery({
	vSchema: V.ByCutoff,
	stmtFn: (qx) =>
		qx
			.select(nonsensitiveCols)
			.from(activeTable)
			.where(sql`${windowExpiresAt} < now() - ${sql.placeholder('cutoff')}::interval`)
			.orderBy(asc(windowExpiresAt))
			.limit(sql.placeholder('limit'))
			.prepare(`${labelPrefix}_select_expired_by_cutoff`),
})

/**
 * Locks and re-reads the verified anchor generation inside the revert
 * transaction. Expiry is re-checked in SQL so a code that crossed its
 * code-expiry boundary while the caller waited cannot be redeemed.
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
					/** Code expiry is clamped to the window on every write, so this implies the window guard too */
					isCodeActive,
				),
			)
			.limit(1)
			.for('update')
			.prepare(`${labelPrefix}_select_from_unexpired_with_code_for_update`),
})

/// UPDATE ///

/**
 * Rotates the code for a resend. The CAS on the code hash means concurrent
 * resends cannot both mail a code, the window guard keeps the recovery-window
 * deadline absolute, and the send floor serializes a burst on one anchor.
 */
export const rotateCode = createPreparedQuery({
	vSchema: V.Rotate,
	stmtFn: (qx) =>
		qx
			.update(activeTable)
			.set({
				codeHash: sql.placeholder('nextCodeHash'),
				codeExpiresAt: sql`LEAST(now() + ${RECOVERY_CODE_EXPIRATION}::interval, ${windowExpiresAt})`,
				attempts: 0,
				lastSentAt: sql`now()`,
			})
			.where(
				and(
					eq(id, sql.placeholder('id')),
					eq(codeHash, sql.placeholder('codeHash')),
					isWindowActive,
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
					/** Code expiry is clamped to the window on every write, so this implies the window guard too */
					isCodeActive,
				),
			)
			.returning({attempts: activeTable.attempts})
			.prepare(`${labelPrefix}_increment_attempts`),
})

/// ARCHIVE ///

/** The live anchor archived by this removal, newest first if duplicates exist. */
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
					eq(archiveTable.archivedByRemoval, true),
					isNotNull(archiveTable.anchorEmail),
					isNotNull(archiveTable.windowExpiresAt),
					sql`${archiveTable.windowExpiresAt} > now()`,
				),
			)
			.orderBy(desc(archiveTable.archiveId))
			.limit(1)
			.prepare(`${labelPrefix}_archive_select_live_by_users_archive_id`),
})

/**
 * Erases `anchorEmail` from up to `limit` archived anchors whose window closed
 * before the retention cutoff. The archived audit row, user links, window, and
 * attempts stay; only the old address is PII. Removal-archived anchors are
 * scrubbed after the window plus retention grace, when restore can no longer
 * re-arm them.
 */
export const scrubArchivedByCutoff = createPreparedQuery({
	vSchema: V.ByCutoff,
	stmtFn: (qx) =>
		qx
			.update(archiveTable)
			.set({anchorEmail: null})
			.where(
				sql`${archiveTable.archiveId} IN (
					SELECT ${archiveTable.archiveId} FROM ${archiveTable}
					WHERE ${archiveTable.windowExpiresAt} < now() - ${sql.placeholder('cutoff')}::interval
						AND ${archiveTable.anchorEmail} IS NOT NULL
					ORDER BY ${archiveTable.windowExpiresAt} ASC
					LIMIT ${sql.placeholder('limit')}
				)`,
			)
			.returning({archiveId: archiveTable.archiveId})
			.prepare(`${labelPrefix}_scrub_archived_by_cutoff`),
})
