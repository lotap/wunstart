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

/** Inserts one or two grants, starting the code and window clocks now. */
export const insert = createQueryFn({
	vSchema: V.InsertManyDistinctKinds,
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

/** Resolves the public grant id, including the code hash. */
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

/** Locks one removed User's grant group. */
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

/** Rotates the code; the CAS and send floor serialize resends. */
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
			.returning({id: grantId, kind, email, createdAt, windowExpiresAt})
			.prepare(`${labelPrefix}_rotate_code`),
})

/** Closes the grant group; zero rows means the restore must roll back. */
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
