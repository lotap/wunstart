import {and, desc, eq, getColumns, sql} from 'drizzle-orm'

import {createPreparedQuery} from '#/db/helpers/query-fns.ts'

import {activeTable, archiveTable, tableName} from './schemas.ts'
import * as V from './validations.ts'

/// PRIMITIVES ///

const labelPrefix = tableName

const {passwordHash, ...nonsensitiveCols} = getColumns(activeTable)

const {id, email, updatedAt, authGeneration} = nonsensitiveCols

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
			.returning({id, email, authGeneration})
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

/**
 * Locks the live User row, if any, while activity logging resolves a moved
 * target. Removal locks this row exclusively before archiving, so a concurrent
 * archival either commits first (no row returned) or waits until the logged
 * activity commits and then re-points it to the archive twin.
 */
export const lockActiveForKeyShare = createPreparedQuery({
	vSchema: V.Select,
	stmtFn: (qx) =>
		qx
			.select({id})
			.from(activeTable)
			.where(eq(id, sql.placeholder('id')))
			.limit(1)
			.for('key share')
			.prepare(`${labelPrefix}_lock_active_by_id`),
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
			.select({id, email, updatedAt, passwordHash, authGeneration})
			.from(activeTable)
			.where(eq(id, sql.placeholder('id')))
			.limit(1)
			.for('update')
			.prepare(`${labelPrefix}_select_identity_for_update`),
})

/**
 * Reads the auth generation without locking. Entry checks capture it
 * before authorization so their transaction can detect a later revocation or
 * auth-state change; authoritative transactions use the ForUpdate variant.
 */
export const selectAuthGeneration = createPreparedQuery({
	vSchema: V.Select,
	stmtFn: (qx) =>
		qx
			.select({authGeneration})
			.from(activeTable)
			.where(eq(id, sql.placeholder('id')))
			.limit(1)
			.prepare(`${labelPrefix}_select_auth_generation`),
})

/**
 * Locks the user row and returns the committed auth generation. Session
 * creation compares it against the value read before credential verification,
 * which serializes the insert against revocation and auth-state changes.
 */
export const selectAuthGenerationForUpdate = createPreparedQuery({
	vSchema: V.Select,
	stmtFn: (qx) =>
		qx
			.select({authGeneration})
			.from(activeTable)
			.where(eq(id, sql.placeholder('id')))
			.limit(1)
			.for('update')
			.prepare(`${labelPrefix}_select_auth_generation_for_update`),
})

const {
	id: _id,
	createdAt: _createdAt,
	updatedAt: _updatedAt,
	authGeneration: _authGeneration,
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

/** Bumps the auth generation and returns the new value; run it in the same transaction as the revocation or auth-state change */
export const incrementAuthGeneration = createPreparedQuery({
	vSchema: V.Select,
	stmtFn: (qx) =>
		qx
			.update(activeTable)
			.set({authGeneration: sql`${authGeneration} + 1`})
			.where(eq(id, sql.placeholder('id')))
			.returning({authGeneration})
			.prepare(`${labelPrefix}_increment_auth_generation`),
})

/// ARCHIVE ///

/// PRIMITIVES ///

const {id: activeId, archiveId} = getColumns(archiveTable)

/// SELECT ///

/**
 * The archived row named by a restore grant, locked for the restore
 * transaction so activity-resolution retries cannot pick the archive twin while
 * the active row is being re-inserted.
 */
export const archiveSelectByArchiveId = createPreparedQuery({
	vSchema: V.ByArchiveId,
	stmtFn: (qx) =>
		qx
			.select()
			.from(archiveTable)
			.where(eq(archiveId, sql.placeholder('archiveId')))
			.limit(1)
			.for('update')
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

/**
 * Locks the newest archive row for an active id while activity logging resolves
 * a moved User target. Restore takes this row `FOR UPDATE`, so after a lock
 * wait the logger rechecks the active table: a concurrent restore either
 * commits first (the active row wins) or waits and its cascade re-points the
 * archived-target activity.
 */
export const lockArchiveForShare = createPreparedQuery({
	vSchema: V.Select,
	stmtFn: (qx) =>
		qx
			.select({archiveId})
			.from(archiveTable)
			.where(eq(activeId, sql.placeholder('id')))
			.orderBy(desc(archiveId))
			.limit(1)
			.for('share')
			.prepare(`${labelPrefix}_lock_archive_by_active_id`),
})
