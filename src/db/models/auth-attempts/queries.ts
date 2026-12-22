import {and, getColumns, sql} from 'drizzle-orm'

import {createPreparedQuery} from '#/db/helpers/query-fns.ts'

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
 * decision are one statement: Postgres serializes the conflicting writers and
 * evaluates the condition against the row's current count. A select-then-update
 * would let a concurrent burst all read the same count and reach the hash
 * together. No returned row means denied; a row older than the window restarts
 * at one in the same statement. The conflict branches share a `clock` CTE
 * referenced across multiple expressions (materialized once by PostgreSQL) and
 * only from `DO UPDATE SET`/`WHERE`, so one `clock_timestamp()` is evaluated
 * after any conflict lock wait and the count, reset `window_start`, and
 * allowance guard cannot split across volatile clock reads; the inserted-row
 * `window_start` is only a statement-time value for a fresh row that does not
 * conflict. Retention sweep stays on `now()`.
 */
export const upsert = createPreparedQuery({
	vSchema: V.Upsert,
	stmtFn: (qx) => {
		const clock = qx
			.$with('clock')
			.as(qx.select({at: sql<Date>`clock_timestamp()`.as('at')}).from(sql`(SELECT 1) AS one`))

		const at = sql`(SELECT at FROM clock)`

		return qx
			.with(clock)
			.insert(activeTable)
			.values({
				scope: sql.placeholder('scope'),
				target: sql.placeholder('target'),
				windowStart: sql`statement_timestamp()`,
				count: 1,
			})
			.onConflictDoUpdate({
				target: [activeTable.scope, activeTable.target],
				set: {
					count: sql`CASE
							WHEN ${windowStart} <= ${at} - ${sql.placeholder('window')}::interval THEN 1
							ELSE ${count} + 1
						END`,
					windowStart: sql`CASE
							WHEN ${windowStart} <= ${at} - ${sql.placeholder('window')}::interval THEN ${at}
							ELSE ${windowStart}
						END`,
				},
				setWhere: sql`${windowStart} <= ${at} - ${sql.placeholder('window')}::interval
						OR ${count} < ${sql.placeholder('allowance')}`,
			})
			.returning({count})
			.prepare(`${labelPrefix}_upsert`)
	},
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
