import {and, desc, eq, getColumns, sql} from 'drizzle-orm'

import {createPreparedQuery} from '#/db/helpers/query-fns.ts'

import {activeTable, archiveTable, tableName} from './schemas.ts'
import * as V from './validations.ts'

/// PRIMITIVES ///

const labelPrefix = tableName

const {passwordHash, ...nonsensitiveCols} = getColumns(activeTable)

const {id, email, updatedAt, sessionGeneration} = nonsensitiveCols

/// INSERT ///

export const insert = createPreparedQuery({
	vSchema: V.Insert,
	stmtFn: (qx) =>
		qx
			.insert(activeTable)
			.values({
				email: sql.placeholder('email'),
				passwordHash: sql.placeholder('passwordHash'),
			})
			.returning({id, email, sessionGeneration})
			.prepare(`${labelPrefix}_insert`),
})

/// SELECT ///

export const select = createPreparedQuery({
	vSchema: V.Select,
	stmtFn: (qx) =>
		qx
			.select()
			.from(activeTable)
			.where(eq(id, sql.placeholder('id')))
			.limit(1)
			.prepare(`${labelPrefix}_select`),
})

export const selectByEmail = createPreparedQuery({
	vSchema: V.ByEmail,
	stmtFn: (qx) =>
		qx
			.select()
			.from(activeTable)
			.where(sql`lower(${email}) = lower(${sql.placeholder('email')})`)
			.limit(1)
			.prepare(`${labelPrefix}_select_by_email`),
})

/**
 * Locks the user row and returns the identity fields a caller must read and
 * mutate atomically: the recovery revert reads the current email and whether a
 * password is set because it clears that password in the same transaction, and
 * removal compares the generation against the value captured at entry.
 */
export const selectIdentityForUpdate = createPreparedQuery({
	vSchema: V.Select,
	stmtFn: (qx) =>
		qx
			.select({id, email, updatedAt, passwordHash, sessionGeneration})
			.from(activeTable)
			.where(eq(id, sql.placeholder('id')))
			.limit(1)
			.for('update')
			.prepare(`${labelPrefix}_select_identity_for_update`),
})

/**
 * Reads the identity generation without locking. Entry checks capture it
 * before authorization so their transaction can detect a later revocation or
 * identity change; authoritative transactions use the ForUpdate variant.
 */
export const selectSessionGeneration = createPreparedQuery({
	vSchema: V.Select,
	stmtFn: (qx) =>
		qx
			.select({sessionGeneration})
			.from(activeTable)
			.where(eq(id, sql.placeholder('id')))
			.limit(1)
			.prepare(`${labelPrefix}_select_session_generation`),
})

/**
 * Locks the user row and returns the committed identity generation. Session
 * creation compares it against the value read before credential verification,
 * which serializes the insert against revocation and identity changes.
 */
export const selectSessionGenerationForUpdate = createPreparedQuery({
	vSchema: V.Select,
	stmtFn: (qx) =>
		qx
			.select({sessionGeneration})
			.from(activeTable)
			.where(eq(id, sql.placeholder('id')))
			.limit(1)
			.for('update')
			.prepare(`${labelPrefix}_select_session_generation_for_update`),
})

const {
	id: _id,
	createdAt: _createdAt,
	updatedAt: _updatedAt,
	sessionGeneration: _sessionGeneration,
	...profileCols
} = nonsensitiveCols

/**
 * Profile identity fields also feed password strength. The server check must
 * stay at least as strict as the client check.
 */
export const selectProfile = createPreparedQuery({
	vSchema: V.Select,
	stmtFn: (qx) =>
		qx
			.select({
				...profileCols,
				hasPassword: sql<boolean>`${passwordHash} IS NOT NULL`,
			})
			.from(activeTable)
			.where(eq(id, sql.placeholder('id')))
			.limit(1)
			.prepare(`${labelPrefix}_select_profile`),
})

/// UPDATE ///

export const updatePasswordHash = createPreparedQuery({
	vSchema: V.UpdatePasswordHash,
	stmtFn: (qx) =>
		qx
			.update(activeTable)
			.set({passwordHash: sql.placeholder('passwordHash')})
			.where(eq(id, sql.placeholder('id')))
			.returning({email, updatedAt})
			.prepare(`${labelPrefix}_update_password_hash`),
})

export const updatePasswordHashIfMatches = createPreparedQuery({
	vSchema: V.UpdatePasswordHashIfMatches,
	stmtFn: (qx) =>
		qx
			.update(activeTable)
			.set({passwordHash: sql.placeholder('newHash')})
			.where(and(eq(id, sql.placeholder('id')), eq(passwordHash, sql.placeholder('passwordHash'))))
			.returning({email, updatedAt})
			.prepare(`${labelPrefix}_update_password_hash_if_matches`),
})

/**
 * Removes the password as part of an identity recovery. The owner returns
 * through an email passcode and sets a new one.
 */
export const clearPasswordHash = createPreparedQuery({
	vSchema: V.Select,
	stmtFn: (qx) =>
		qx
			.update(activeTable)
			.set({passwordHash: null})
			.where(eq(id, sql.placeholder('id')))
			.returning({id})
			.prepare(`${labelPrefix}_clear_password_hash`),
})

export const updateEmail = createPreparedQuery({
	vSchema: V.UpdateEmail,
	stmtFn: (qx) =>
		qx
			.update(activeTable)
			.set({email: sql.placeholder('email')})
			.where(eq(id, sql.placeholder('id')))
			.returning({email, updatedAt})
			.prepare(`${labelPrefix}_update_email`),
})

/** Bumps the identity generation and returns the new value; run it in the same transaction as the revocation or identity change */
export const incrementSessionGeneration = createPreparedQuery({
	vSchema: V.Select,
	stmtFn: (qx) =>
		qx
			.update(activeTable)
			.set({sessionGeneration: sql`${sessionGeneration} + 1`})
			.where(eq(id, sql.placeholder('id')))
			.returning({sessionGeneration})
			.prepare(`${labelPrefix}_increment_session_generation`),
})

/// ARCHIVE ///

/// PRIMITIVES ///

const {id: activeId, archiveId} = getColumns(archiveTable)

/// SELECT ///

/** The archived row named by a restore grant. */
export const archiveSelectByArchiveId = createPreparedQuery({
	vSchema: V.ByArchiveId,
	stmtFn: (qx) =>
		qx
			.select()
			.from(archiveTable)
			.where(eq(archiveId, sql.placeholder('archiveId')))
			.limit(1)
			.prepare(`${labelPrefix}_archive_select_by_archive_id`),
})

export const archiveSelectByActiveId = createPreparedQuery({
	vSchema: V.Select,
	stmtFn: (qx) =>
		qx
			.select({archiveId})
			.from(archiveTable)
			.where(eq(activeId, sql.placeholder('id')))
			/** Restored ids can be removed again, so pick the newest archive row. */
			.orderBy(desc(archiveId))
			.limit(1)
			.prepare(`${labelPrefix}_archive_select_by_active_id`),
})
