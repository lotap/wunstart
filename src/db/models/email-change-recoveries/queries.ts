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

/**
 * Expiry flags compare against `statement_timestamp()` (fixed for the
 * statement), so two flags returned together cannot read different times; lock
 * reads omit flags and callers re-read after any lock wait.
 */
const isWindowActive = sql<boolean>`${windowExpiresAt} > statement_timestamp()`

const isCodeActive = sql<boolean>`${activeTable.codeExpiresAt} > statement_timestamp()`

/// INSERT ///

export const insert = createPreparedQuery({
	vSchema: V.Insert,
	stmtFn: (qx) => {
		const at = sql`statement_timestamp()`

		return qx
			.insert(activeTable)
			.values({
				userId: sql.placeholder('userId'),
				anchorEmail: sql.placeholder('anchorEmail'),
				codeHash: sql.placeholder('codeHash'),
				codeExpiresAt: sql`LEAST(${at} + ${RECOVERY_CODE_EXPIRATION}::interval, ${at} + ${RECOVERY_WINDOW}::interval)`,
				windowExpiresAt: sql`${at} + ${RECOVERY_WINDOW}::interval`,
				lastSentAt: at,
			})
			.returning({id, anchorEmail, windowExpiresAt})
			.prepare(`${labelPrefix}_insert`)
	},
})

/// SELECT ///

/**
 * Locks one anchor by id for its archive cascade. A concurrent resend rotation
 * or recovery attempt reservation either commits before the lock or waits and
 * loses its guarded update after the row is deleted, so the archive copy
 * matches the deleted row.
 */
export const select = createPreparedQuery({
	vSchema: V.Select,
	stmtFn: (qx) =>
		qx
			.select(nonsensitiveCols)
			.from(activeTable)
			.where(eq(id, sql.placeholder('id')))
			.limit(1)
			.for('update')
			.prepare(`${labelPrefix}_select`),
})

/**
 * The single anchor row for a User, with an active flag from one statement
 * snapshot so the caller never compares its clock with the database’s.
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
 * The User’s anchor row only while its window is live at statement execution.
 * The anchor change uses this as the final keep decision after its row lock and
 * all other waits; a closed window returns no row and the change archives the
 * expired anchor and arms a new one.
 */
export const selectLiveByUser = createPreparedQuery({
	vSchema: V.ByUser,
	stmtFn: (qx) =>
		qx
			.select(nonsensitiveCols)
			.from(activeTable)
			.where(
				and(
					eq(nonsensitiveCols.userId, sql.placeholder('userId')),
					sql`${windowExpiresAt} > statement_timestamp()`,
				),
			)
			.limit(1)
			.prepare(`${labelPrefix}_select_live_by_user`),
})

/**
 * Locks the User’s active anchor row for archive or change decisions; the
 * caller runs any fresh decision-time flag read after this lock returns.
 */
export const selectByUserForUpdate = createPreparedQuery({
	vSchema: V.ByUser,
	stmtFn: (qx) =>
		qx
			.select(nonsensitiveCols)
			.from(activeTable)
			.where(eq(nonsensitiveCols.userId, sql.placeholder('userId')))
			.limit(1)
			.for('update')
			.prepare(`${labelPrefix}_select_by_user_for_update`),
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
 * Locks the verified anchor generation by id and code hash inside the revert
 * transaction, returning the full row without active flags. Expiry is
 * deliberately not a predicate here: a lock wait can cross a deadline, so the
 * caller checks active flags from a fresh post-lock read.
 */
export const selectWithCodeForUpdate = createPreparedQuery({
	vSchema: V.WithCode,
	stmtFn: (qx) =>
		qx
			.select()
			.from(activeTable)
			.where(and(eq(id, sql.placeholder('id')), eq(codeHash, sql.placeholder('codeHash'))))
			.limit(1)
			.for('update')
			.prepare(`${labelPrefix}_select_with_code_for_update`),
})

/// UPDATE ///

/**
 * Rotates the code for a resend. Caller must first hold the anchor row lock
 * from {@link selectWithCodeForUpdate} and recheck the address under the
 * address lock in the same transaction. The CAS on the code hash means
 * concurrent resends cannot both mail a code, the window guard keeps the
 * recovery-window deadline absolute, and the send floor serializes a burst on
 * one anchor. The send floor, window guard, new code expiry, and `lastSentAt`
 * share one post-lock statement snapshot instead of separate clock reads.
 */
export const rotateCode = createPreparedQuery({
	vSchema: V.Rotate,
	stmtFn: (qx) => {
		const at = sql`statement_timestamp()`

		return qx
			.update(activeTable)
			.set({
				codeHash: sql.placeholder('nextCodeHash'),
				codeExpiresAt: sql`LEAST(${at} + ${RECOVERY_CODE_EXPIRATION}::interval, ${windowExpiresAt})`,
				attempts: 0,
				lastSentAt: at,
			})
			.where(
				and(
					eq(id, sql.placeholder('id')),
					eq(codeHash, sql.placeholder('codeHash')),
					sql`${windowExpiresAt} > ${at}`,
					sql`${lastSentAt} <= ${at} - ${RECOVERY_RESEND_FLOOR}::interval`,
				),
			)
			.returning({id, anchorEmail, windowExpiresAt})
			.prepare(`${labelPrefix}_rotate_code`)
	},
})

/**
 * Re-arms the removal-archived recovery anchor as the restore op's final write
 * after every lock-waiting operation and the grant close. A single INSERT ...
 * SELECT evaluates the anchor window at statement execution, so an expired
 * anchor is never inserted and no candidate active row needs deletion; the
 * returned row supplies the post-commit notice data only when live.
 */
export const insertRearmedAnchor = createQueryFn({
	vSchema: V.RearmRestored,
	query: (qx, {usersArchiveId, userId, codeHash: nextCodeHash}) => {
		const at = sql`statement_timestamp()`

		return qx
			.insert(activeTable)
			.select((qb) =>
				qb
					.select({
						id: archiveTable.id,
						createdAt: archiveTable.createdAt,
						userId: sql<string>`${userId}::uuid`.as('user_id'),
						anchorEmail: archiveTable.anchorEmail,
						codeHash: sql<string>`${nextCodeHash}::text`.as('code_hash'),
						codeExpiresAt:
							sql<Date>`LEAST(${at} + ${RECOVERY_CODE_EXPIRATION}::interval, ${archiveTable.windowExpiresAt})`.as(
								'code_expires_at',
							),
						windowExpiresAt: archiveTable.windowExpiresAt,
						attempts: sql<number>`0`.as('attempts'),
						lastSentAt: sql`${at}`.as('last_sent_at'),
					})
					.from(archiveTable)
					.where(
						and(
							eq(archiveTable.usersArchiveId, usersArchiveId),
							eq(archiveTable.archivedByRemoval, true),
							isNotNull(archiveTable.anchorEmail),
							isNotNull(archiveTable.windowExpiresAt),
							sql`${archiveTable.windowExpiresAt} > ${at}`,
							sql`NOT EXISTS (
								SELECT 1
								FROM ${activeTable}
								WHERE ${activeTable.userId} = ${userId}
							)`,
						),
					)
					.orderBy(desc(archiveTable.archiveId))
					.limit(1),
			)
			.returning({
				anchorEmail: activeTable.anchorEmail,
				windowExpiresAt: activeTable.windowExpiresAt,
			})
	},
})

/**
 * Reserves a verification attempt before the Argon2 comparison. Caller must
 * first hold the verified anchor row lock from {@link selectWithCodeForUpdate}
 * in the same transaction; the row guards then restrict the increment to the
 * same unexpired code generation, so a concurrent resend or the transaction’s
 * burn cannot be overwritten. There is no max: a wrong guess is audited but
 * never retires the anchor.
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

/**
 * The live anchor archived by removal, newest first if duplicates exist. The
 * window check uses database time; restore’s early read only decides whether to
 * hash a code, and its final guarded rearm re-checks the window before
 * inserting.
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
					eq(archiveTable.archivedByRemoval, true),
					isNotNull(archiveTable.anchorEmail),
					isNotNull(archiveTable.windowExpiresAt),
					sql`${archiveTable.windowExpiresAt} > statement_timestamp()`,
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
