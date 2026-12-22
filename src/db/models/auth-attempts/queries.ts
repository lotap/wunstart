import {and, eq, getColumns, sql} from 'drizzle-orm'

import {createPreparedQuery, evaluatedAtParameter} from '#/db/helpers/query-fns.ts'

import {activeTable, tableName} from './schemas.ts'
import * as V from './validations.ts'

/// PRIMITIVES ///

const labelPrefix = tableName

const {count, scope, target, windowStart} = getColumns(activeTable)

/// INSERT ///

/**
 * Upserts the auth attempt row for `target` while under the allowance, or reports the allowance as exhausted.
 *
 * The allowance guard lives in the upsert's own WHERE, so the increment and the
 * evaluation are one statement: Postgres serializes the conflicting writers and
 * evaluates the condition against the row's current count. No returned row
 * means denied; a row whose window closed before `evaluatedAt` restarts in the same
 * statement. Caller must hold the target claim and supply the captured
 * `evaluatedAt`; every branch compares and writes against it. Retention sweep
 * stays on transaction time.
 */
export const upsert = createPreparedQuery({
	vSchema: V.Upsert,
	stmtFn: (qx) => {
		const evaluatedAt = evaluatedAtParameter()

		return qx
			.insert(activeTable)
			.values({
				scope: sql.placeholder('scope'),
				target: sql.placeholder('target'),
				windowStart: evaluatedAt,
				count: 1,
			})
			.onConflictDoUpdate({
				target: [activeTable.scope, activeTable.target],
				set: {
					count: sql`CASE
							WHEN ${windowStart} <= ${evaluatedAt} - ${sql.placeholder('window')}::interval THEN 1
							ELSE ${count} + 1
						END`,
					windowStart: sql`CASE
							WHEN ${windowStart} <= ${evaluatedAt} - ${sql.placeholder('window')}::interval THEN ${evaluatedAt}
							ELSE ${windowStart}
						END`,
				},
				setWhere: sql`${windowStart} <= ${evaluatedAt} - ${sql.placeholder('window')}::interval
						OR ${count} < ${sql.placeholder('allowance')}`,
			})
			.returning({count})
			.prepare(`${labelPrefix}_upsert`)
	},
})

/// SELECT ///

/**
 * Locks the existing `(scope, target)` row before the caller captures
 * evaluatedAt. A concurrent purge DELETE can hold this row; waiting here
 * happens before time capture, so the later upsert cannot write a pre-wait
 * window start after the lock wait.
 */
export const lockByScopeAndTargetForUpdate = createPreparedQuery({
	vSchema: V.ByScopeAndTarget,
	stmtFn: (qx) =>
		qx
			.select({count})
			.from(activeTable)
			.where(and(eq(scope, sql.placeholder('scope')), eq(target, sql.placeholder('target'))))
			.limit(1)
			.for('update')
			.prepare(`${labelPrefix}_lock_by_scope_and_target_for_update`),
})

/// DELETE ///

/**
 * Deletes at most `limit` rows whose window closed before the cutoff.
 *
 * Bounded like the activity archive: the sweep targets exactly the table a
 * credential-stuffing run inflates, one row per (scope, target), so an unbounded
 * DELETE would grow one transaction and its `RETURNING` buffer with the backlog.
 * The caller loops until a short batch. The cutoff uses transaction-start `now()`.
 * The outer row is rechecked against the cutoff after any lock wait: the
 * uncorrelated subquery only bounds the batch, so a concurrent upsert that
 * resets `windowStart` resets the row out of deletion instead of losing its
 * fresh count.
 */
export const deleteByCutoff = createPreparedQuery({
	vSchema: V.ByCutoff,
	stmtFn: (qx) =>
		qx
			.delete(activeTable)
			.where(
				and(
					sql`(${scope}, ${target}) IN (
						SELECT ${scope}, ${target} FROM ${activeTable}
						WHERE ${windowStart} < now() - ${sql.placeholder('cutoff')}::interval
						LIMIT ${sql.placeholder('limit')}
					)`,
					sql`${windowStart} < now() - ${sql.placeholder('cutoff')}::interval`,
				),
			)
			.returning({scope})
			.prepare(`${labelPrefix}_delete_by_cutoff`),
})
