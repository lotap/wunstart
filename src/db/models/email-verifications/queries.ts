import {and, asc, eq, getColumns, isNotNull, or, sql} from 'drizzle-orm'

import {createPreparedQuery, evaluatedAtParameter} from '#/db/helpers/query-fns.ts'

import {PASSCODE_EXPIRATION} from './consts.ts'
import {activeTable, archiveTable, tableName} from './schemas.ts'
import * as V from './validations.ts'

/// PRIMITIVES ///

const labelPrefix = tableName

const {passcodeHash, ...nonsensitiveCols} = getColumns(activeTable)

const {id, anonId, userId, attempts, email, expiresAt} = nonsensitiveCols

/**
 * How far from expiry a row must be before the requester may ask again: the full
 * lifespan less one minute. One definition serves the rotation guard and the
 * timestamp both writes return for the resend countdown, so what the server
 * allows and what the button counts down to cannot disagree.
 *
 * The parentheses are load-bearing: a fragment interpolated after `-` expands
 * without them, and `expires_at - a - b` subtracts twice
 */
const resendFloor = sql`(${PASSCODE_EXPIRATION}::interval - interval '1 minute')`

/// INSERT ///

/**
 * Inserts a verification row with its expiry from the caller’s evaluation time,
 * matching the expiry checks and writes below. Retention cutoffs stay on
 * transaction-start `now()`.
 */
export const insert = createPreparedQuery({
	vSchema: V.Insert,
	stmtFn: (qx) => {
		const evaluatedAt = evaluatedAtParameter()

		return qx
			.insert(activeTable)
			.values({
				anonId: sql.placeholder('anonId'),
				userId: sql.placeholder('userId'),
				email: sql.placeholder('email'),
				passcodeHash: sql.placeholder('passcodeHash'),
				expiresAt: sql`${evaluatedAt} + ${PASSCODE_EXPIRATION}::interval`,
			})
			.returning({id, expiresAt, resendAvailableAt: sql<Date>`${expiresAt} - ${resendFloor}`})
			.prepare(`${labelPrefix}_insert`)
	},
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
 * Locks one verification row by id before a guarded expiry check/increment or
 * burn delete. The lock read has no clock predicate, so the following guarded
 * write evaluates its expiry after any wait this lock incurred.
 */
export const lockForUpdate = createPreparedQuery({
	vSchema: V.Select,
	stmtFn: (qx) =>
		qx
			.select({id})
			.from(activeTable)
			.where(eq(id, sql.placeholder('id')))
			.limit(1)
			.for('update')
			.prepare(`${labelPrefix}_lock_for_update`),
})

/**
 * Locks the existing row for one email + Anon/User identity before the guarded
 * resend rotation. The lock read has no clock predicate, so the rotation’s
 * resend-floor guard and expiry write use one post-lock statement snapshot.
 */
export const lockByEmailAndEntityId = createPreparedQuery({
	vSchema: V.ByEmailAndEntityId,
	stmtFn: (qx) =>
		qx
			.select({id})
			.from(activeTable)
			.where(
				and(
					or(
						and(isNotNull(anonId), eq(anonId, sql.placeholder('anonId'))),
						and(isNotNull(userId), eq(userId, sql.placeholder('userId'))),
					),
					sql`lower(${email}) = lower(${sql.placeholder('email')})`,
				),
			)
			.limit(1)
			.for('update')
			.prepare(`${labelPrefix}_lock_by_email_and_entity_id`),
})

export const selectByAnon = createPreparedQuery({
	vSchema: V.ByAnon,
	stmtFn: (qx) =>
		qx
			.select(nonsensitiveCols)
			.from(activeTable)
			.where(eq(anonId, sql.placeholder('anonId')))
			.for('update')
			.prepare(`${labelPrefix}_select_by_anon`),
})

export const selectByUser = createPreparedQuery({
	vSchema: V.ByUser,
	stmtFn: (qx) =>
		qx
			.select(nonsensitiveCols)
			.from(activeTable)
			.where(eq(userId, sql.placeholder('userId')))
			.for('update')
			.prepare(`${labelPrefix}_select_by_user`),
})

export const selectByEmail = createPreparedQuery({
	vSchema: V.ByEmail,
	stmtFn: (qx) =>
		qx
			.select(nonsensitiveCols)
			.from(activeTable)
			.where(sql`lower(${email}) = lower(${sql.placeholder('email')})`)
			.for('update')
			.prepare(`${labelPrefix}_select_by_email`),
})

/**
 * Read-only entry pre-check evaluated in one statement snapshot. The mutation
 * paths lock the row and recheck against their captured evaluation time.
 */
export const selectFromUnexpiredByEmailAndEntityId = createPreparedQuery({
	vSchema: V.ByEmailAndEntityId,
	stmtFn: (qx) =>
		qx
			.select() // INCLUDES PASSCODE_HASH
			.from(activeTable)
			.where(
				and(
					or(
						and(isNotNull(anonId), eq(anonId, sql.placeholder('anonId'))),
						and(isNotNull(userId), eq(userId, sql.placeholder('userId'))),
					),
					sql`lower(${email}) = lower(${sql.placeholder('email')})`,
					sql`${expiresAt} > statement_timestamp()`,
				),
			)
			.limit(1)
			.prepare(`${labelPrefix}_select_from_unexpired_by_email_and_entity_id`),
})

export const selectWithPasscode = createPreparedQuery({
	vSchema: V.WithPasscode,
	stmtFn: (qx) =>
		qx
			.select(nonsensitiveCols)
			.from(activeTable)
			.where(and(eq(id, sql.placeholder('id')), eq(passcodeHash, sql.placeholder('passcodeHash'))))
			.limit(1)
			.for('update')
			.prepare(`${labelPrefix}_select_with_passcode`),
})

/**
 * Expired verification rows past the retention cutoff, oldest first and capped
 * at `limit`. The daily archive sweep moves each batch to the archive twin and
 * removes the active rows.
 */
export const selectExpiredByCutoff = createPreparedQuery({
	vSchema: V.ByCutoff,
	stmtFn: (qx) =>
		qx
			.select(nonsensitiveCols)
			.from(activeTable)
			.where(sql`${expiresAt} < now() - ${sql.placeholder('cutoff')}::interval`)
			.orderBy(asc(expiresAt))
			.limit(sql.placeholder('limit'))
			.prepare(`${labelPrefix}_select_expired_by_cutoff`),
})

/// UPDATE ///

/**
 * Reserves one attempt before the Argon2 comparison: increments `attempts` only
 * while the row matches the same passcode hash and entity, remains unexpired
 * at the caller’s evaluation time, and is under the per-code max. Caller must
 * first hold the row lock from {@link lockForUpdate} in the same transaction.
 */
export const incrementAttempts = createPreparedQuery({
	vSchema: V.Update,
	stmtFn: (qx) => {
		const evaluatedAt = evaluatedAtParameter()

		return qx
			.update(activeTable)
			.set({attempts: sql`${activeTable.attempts} + 1`})
			.where(
				and(
					eq(id, sql.placeholder('id')),
					or(
						and(isNotNull(anonId), eq(anonId, sql.placeholder('anonId'))),
						and(isNotNull(userId), eq(userId, sql.placeholder('userId'))),
					),
					eq(passcodeHash, sql.placeholder('passcodeHash')),
					sql`${expiresAt} > ${evaluatedAt}`,
					sql`${attempts} < ${sql.placeholder('maxAttempts')}`,
				),
			)
			.returning({attempts})
			.prepare(`${labelPrefix}_increment_attempts`)
	},
})

/**
 * Rotates the passcode for a row old enough to resend and starts a new per-code
 * attempt budget. Restarting the per-code counter is intentional: it bounds one
 * code generation, while failure weight bounds guesses across codes for every flow
 * and, for unauthenticated presentations, `_attempt-allowance.ts` bounds them
 * before the hash. Neither is touched here. Caller must first hold the row lock
 * from {@link lockByEmailAndEntityId} and supply the captured `evaluatedAt`; the
 * resend-floor guard and new expiry use that same time.
 */
export const rotateExpiringCodeByEmail = createPreparedQuery({
	vSchema: V.Insert,
	stmtFn: (qx) => {
		const evaluatedAt = evaluatedAtParameter()

		return qx
			.update(activeTable)
			.set({
				attempts: 0,
				expiresAt: sql`${evaluatedAt} + ${PASSCODE_EXPIRATION}::interval`,
				passcodeHash: sql.placeholder('passcodeHash'),
			})
			.where(
				and(
					sql`lower(${email}) = lower(${sql.placeholder('email')})`,
					or(
						and(isNotNull(anonId), eq(anonId, sql.placeholder('anonId'))),
						and(isNotNull(userId), eq(userId, sql.placeholder('userId'))),
					),
					// Rotation window: the row must be at least a minute old. A row minted
					// less than a minute ago still expires past this threshold, so it fails
					// the comparison and the re-request is refused instead of rotating.
					sql`${expiresAt} < ${evaluatedAt} + ${resendFloor}`,
				),
			)
			.returning({id, expiresAt, resendAvailableAt: sql<Date>`${expiresAt} - ${resendFloor}`})
			.prepare(`${labelPrefix}_rotate_expiring_code_by_email`)
	},
})

/// DELETE ///

/**
 * Deletes the row only if it is unexpired at the caller’s evaluation time, holds
 * the same passcode hash and entity, and matches the id. Caller must first hold
 * the row lock from {@link lockForUpdate} in the same transaction.
 */
export const deleteFromUnexpiredWithPasscodeAndEntityId = createPreparedQuery({
	vSchema: V.WithPasscodeAndEntityId,
	stmtFn: (qx) => {
		const evaluatedAt = evaluatedAtParameter()

		return qx
			.delete(activeTable)
			.where(
				and(
					eq(id, sql.placeholder('id')),
					or(
						and(isNotNull(anonId), eq(anonId, sql.placeholder('anonId'))),
						and(isNotNull(userId), eq(userId, sql.placeholder('userId'))),
					),
					eq(passcodeHash, sql.placeholder('passcodeHash')),
					sql`${expiresAt} > ${evaluatedAt}`,
				),
			)
			.returning()
			.prepare(`${labelPrefix}_delete_from_unexpired_with_passcode_and_entity_id`)
	},
})

/// ARCHIVE ///

/// PRIMITIVES ///

const {id: activeId, archivedAt} = getColumns(archiveTable)

/// UPDATE ///

export const archiveAddVerified = createPreparedQuery({
	vSchema: V.ArchiveAddVerified,
	stmtFn: (qx) =>
		qx
			.update(archiveTable)
			.set({verifiedAt: sql`${archivedAt}`, userId: sql.placeholder('userId')})
			.where(eq(activeId, sql.placeholder('id')))
			.prepare(`${labelPrefix}_archive_add_verified`),
})
