import {and, asc, desc, eq, getColumns, isNotNull, sql} from 'drizzle-orm'

import {
	createPreparedQuery,
	createQueryFn,
	evaluatedAtParameter,
	evaluatedAtSql,
} from '#/db/helpers/query-fns.ts'

import {RECOVERY_CODE_EXPIRATION, RECOVERY_RESEND_FLOOR, RECOVERY_WINDOW} from './consts.ts'
import {activeTable, archiveTable, tableName} from './schemas.ts'
import * as V from './validations.ts'

/// PRIMITIVES ///

const labelPrefix = tableName

const withCodeCols = getColumns(activeTable)

const {codeHash, ...nonsensitiveCols} = withCodeCols

const {id, anchorEmail, windowExpiresAt, lastSentAt} = nonsensitiveCols

/// INSERT ///

export const insert = createPreparedQuery({
	vSchema: V.Insert,
	stmtFn: (qx) => {
		const evaluatedAt = evaluatedAtParameter()

		return qx
			.insert(activeTable)
			.values({
				userId: sql.placeholder('userId'),
				anchorEmail: sql.placeholder('anchorEmail'),
				codeHash: sql.placeholder('codeHash'),
				codeExpiresAt: sql`LEAST(${evaluatedAt} + ${RECOVERY_CODE_EXPIRATION}::interval, ${evaluatedAt} + ${RECOVERY_WINDOW}::interval)`,
				windowExpiresAt: sql`${evaluatedAt} + ${RECOVERY_WINDOW}::interval`,
				lastSentAt: evaluatedAt,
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
 * The single anchor row for a User, returning raw timestamps for comparison
 * against the caller’s captured evaluation time.
 */
export const selectByUser = createPreparedQuery({
	vSchema: V.ByUser,
	stmtFn: (qx) =>
		qx
			.select(nonsensitiveCols)
			.from(activeTable)
			.where(eq(nonsensitiveCols.userId, sql.placeholder('userId')))
			.limit(1)
			.prepare(`${labelPrefix}_select_by_user`),
})

/**
 * Locks the User’s active anchor row for archive or change branches; callers
 * claim the address scopes first, lock this row, then capture the evaluation time
 * and decide from the locked row’s raw timestamps.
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
 * returned with raw timestamps; callers compare them against their captured
 * evaluation time and fail safe when more than one active row exists.
 */
export const selectByAnchorEmail = createPreparedQuery({
	vSchema: V.ByAnchorEmail,
	stmtFn: (qx) =>
		qx
			.select(withCodeCols)
			.from(activeTable)
			.where(sql`lower(${anchorEmail}) = lower(${sql.placeholder('anchorEmail')})`)
			.prepare(`${labelPrefix}_select_by_anchor_email`),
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
 * transaction, returning the raw row. Expiry is deliberately not a predicate
 * here: the caller captures its evaluation time after this lock and compares the
 * raw timestamps against it.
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
		const evaluatedAt = evaluatedAtParameter()

		return qx
			.update(activeTable)
			.set({
				codeHash: sql.placeholder('nextCodeHash'),
				codeExpiresAt: sql`LEAST(${evaluatedAt} + ${RECOVERY_CODE_EXPIRATION}::interval, ${windowExpiresAt})`,
				attempts: 0,
				lastSentAt: evaluatedAt,
			})
			.where(
				and(
					eq(id, sql.placeholder('id')),
					eq(codeHash, sql.placeholder('codeHash')),
					sql`${windowExpiresAt} > ${evaluatedAt}`,
					sql`${lastSentAt} <= ${evaluatedAt} - ${RECOVERY_RESEND_FLOOR}::interval`,
				),
			)
			.returning({id, anchorEmail, windowExpiresAt})
			.prepare(`${labelPrefix}_rotate_code`)
	},
})

/**
 * Re-arms the removal-archived recovery anchor as the restore op's final write
 * after every lock-waiting operation and the grant close. A single INSERT ...
 * SELECT compares the archived anchor window against `evaluatedAt`, so
 * an expired anchor is never inserted and no candidate active row needs
 * deletion; the returned row supplies the post-commit notice data only when
 * live.
 */
export const insertRearmedAnchor = createQueryFn({
	vSchema: V.RearmRestored,
	query: (qx, {usersArchiveId, userId, codeHash: nextCodeHash, evaluatedAt: evaluatedAtValue}) => {
		const evaluatedAt = evaluatedAtSql(evaluatedAtValue)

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
							sql<Date>`LEAST(${evaluatedAt} + ${RECOVERY_CODE_EXPIRATION}::interval, ${archiveTable.windowExpiresAt})`.as(
								'code_expires_at',
							),
						windowExpiresAt: archiveTable.windowExpiresAt,
						attempts: sql<number>`0`.as('attempts'),
						lastSentAt: sql`${evaluatedAt}`.as('last_sent_at'),
					})
					.from(archiveTable)
					.where(
						and(
							eq(archiveTable.usersArchiveId, usersArchiveId),
							eq(archiveTable.archivedByRemoval, true),
							isNotNull(archiveTable.anchorEmail),
							isNotNull(archiveTable.windowExpiresAt),
							sql`${archiveTable.windowExpiresAt} > ${evaluatedAt}`,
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
 * and supply the captured `evaluatedAt`; the row guards restrict the
 * increment to the same unexpired code generation, so a concurrent resend or
 * the transaction’s burn cannot be overwritten. There is no max: a wrong guess
 * is audited but never retires the anchor.
 */
export const incrementAttempts = createPreparedQuery({
	vSchema: V.IncrementAttempts,
	stmtFn: (qx) => {
		const evaluatedAt = evaluatedAtParameter()

		return qx
			.update(activeTable)
			.set({attempts: sql`${activeTable.attempts} + 1`})
			.where(
				and(
					eq(id, sql.placeholder('id')),
					eq(codeHash, sql.placeholder('codeHash')),
					/** Code expiry is clamped to the window on every write, so this implies the window guard too */
					sql`${activeTable.codeExpiresAt} > ${evaluatedAt}`,
				),
			)
			.returning({attempts: activeTable.attempts})
			.prepare(`${labelPrefix}_increment_attempts`)
	},
})

/// ARCHIVE ///

/**
 * The live anchor archived by removal, newest first if duplicates exist. The
 * caller supplies `evaluatedAt` for the early restore read that decides whether to hash
 * a code; the final guarded rearm re-checks the window at its own evaluation time
 * before inserting.
 */
export const archiveSelectLiveByUsersArchiveId = createPreparedQuery({
	vSchema: V.LiveArchiveByUsersArchiveId,
	stmtFn: (qx) => {
		const evaluatedAt = evaluatedAtParameter()

		return qx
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
					sql`${archiveTable.windowExpiresAt} > ${evaluatedAt}`,
				),
			)
			.orderBy(desc(archiveTable.archiveId))
			.limit(1)
			.prepare(`${labelPrefix}_archive_select_live_by_users_archive_id`)
	},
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
