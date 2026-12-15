import {getColumns} from 'drizzle-orm'
import type {EffectDrizzleQueryError} from 'drizzle-orm/effect-core'
import type {PgInsertValue, PgTable} from 'drizzle-orm/pg-core'
import {Effect, Schema} from 'effect'
import type {SchemaError} from 'effect/Schema'
import type {SqlError} from 'effect/sql/SqlError'

import type {ArchiveCountMismatchError, ArchiveNotFoundError} from '#/db/helpers/archive-fns.ts'
import type {Tx} from '#/db/helpers/types.ts'
import {DB} from '#/db/index.ts'

/**
 * Thrown when a restore's select found no archived rows. An optional child
 * restore (the email-change anchor) catches it and continues; the restored
 * entity itself does not, because its archive row must exist.
 */
export class RestoreNotFoundError extends Schema.TaggedError<
	RestoreNotFoundError,
	{readonly brand: unique symbol}
>()('RestoreNotFoundError', {message: Schema.String}) {}

/** Reads the archived rows to restore for a given input, inside the caller's transaction */
type RestoreSelectFn<InputRecord, ArchivedRow> = (
	input: InputRecord,
	tx: Tx,
) => Effect.Effect<ArchivedRow[], EffectDrizzleQueryError | SchemaError, DB>

/**
 * An effect that records a dependency of the restored rows (cascade or re-point).
 * Archive errors are in the channel because `createArchiveFn` can raise them: a
 * count mismatch rolls the transaction back and the restore caller’s
 * `retryTransientOrArchiveRace` re-runs it, while not-found surfaces as a failure
 * — unreachable when the cascade selects its row in the same transaction, as the
 * locked bans in a User restore do. Neither is caught inside a cascade.
 */
type RestoreCascade = Effect.Effect<
	unknown,
	| EffectDrizzleQueryError
	| RestoreNotFoundError
	| ArchiveNotFoundError
	| ArchiveCountMismatchError
	// `unstableApiUsage` flags the SqlError type. Drizzle's Effect adapter can fail
	// with it, so it stays in this union; callers classify it through
	// `_extract-pg-error.ts` only, and no shape is relied on here.
	// @effect-diagnostics-next-line unstableApiUsage:off
	| SqlError
	| SchemaError,
	DB
>

/** Non-empty archived-row batch: the select returning no rows is a separate error */
type RestoreRows<ArchivedRow> = [ArchivedRow, ...ArchivedRow[]]

/**
 * Convenience function to reduce boilerplate for restoring archived rows into
 * their active table.
 *
 * Selects the archived rows, maps each to an active insert value, inserts them,
 * runs the cascades sequentially, and returns the inserted rows. Unlike
 * `createArchiveFn`, it never opens, commits, or rolls back a transaction: the
 * caller supplies one because a restore also closes the restore grants and
 * restores related models, and those must commit or roll back together. It also
 * never deletes or mutates the archive rows — they stay the permanent record.
 *
 * `ArchivedRow` is the select's row shape, not necessarily the archive table's
 * full row: a model may project away PII-nullable columns or join its parent.
 * The default mapper copies the row's active columns and drops the archive-only
 * ones (`archiveId`, `archivedAt`, `usersArchiveId`). That is only correct when
 * the selected row is the archive twin's straight mirror; a model whose archive
 * shape or policy differs (the user's email and password, the anchor's code)
 * passes `toActiveRow`.
 *
 * The caller owns the order: the restored entity first, then models that
 * reference it keyed by `usersArchiveId`, then closes the grant group.
 */
export function createRestoreFn<
	InputRecord extends Record<string, string | bigint | number | null>,
	ArchivedRow extends {id: string},
	TActiveTable extends PgTable,
>({
	selectFn,
	activeTable,
	archiveTable,
	toActiveRow,
	cascades,
}: {
	selectFn: RestoreSelectFn<InputRecord, ArchivedRow>
	activeTable: TActiveTable
	archiveTable: PgTable
	toActiveRow?: (archived: ArchivedRow, input: InputRecord) => PgInsertValue<TActiveTable>
	cascades?: (tx: Tx, rows: RestoreRows<ArchivedRow>, input: InputRecord) => RestoreCascade[]
}) {
	const activeColumns = new Set(Object.keys(getColumns(activeTable)))

	const archiveOnlyColumns = new Set(
		Object.keys(getColumns(archiveTable)).filter((column) => !activeColumns.has(column)),
	)

	const defaultToActiveRow = (archived: ArchivedRow): PgInsertValue<TActiveTable> => {
		const activeRow = Object.fromEntries(
			Object.entries(archived).filter(([column]) => !archiveOnlyColumns.has(column)),
		)

		// SAFETY: filtering the archived row to keys the active twin also declares
		// leaves exactly the active insert shape. The values are the archived row's
		// own column values, which the insert statement encodes for those columns;
		// models whose types diverge pass `toActiveRow` instead.
		return activeRow as PgInsertValue<TActiveTable>
	}

	const mapToActiveRow = toActiveRow ?? defaultToActiveRow

	return Effect.fn(function* (
		input: InputRecord,
		{
			tx,
		}: {
			tx: Tx
		},
	) {
		const archivedRows = yield* selectFn(input, tx)

		const [firstRow, ...remainingRows] = archivedRows

		if (!firstRow)
			return yield* new RestoreNotFoundError({
				message: 'RESTORE ERROR: NO ARCHIVED ROWS FOR THE GIVEN INPUT',
			})

		const rows: RestoreRows<ArchivedRow> = [firstRow, ...remainingRows]

		const insertedRows = yield* tx
			.insert(activeTable)
			.values(rows.map((archived) => mapToActiveRow(archived, input)))
			.returning()

		/**
		 * Cascades run sequentially. Every statement serializes on the transaction's
		 * single connection anyway, so concurrency here only adds fibers, and an
		 * unbounded fan-out over a data-sized cascade list would grow the
		 * transaction with the batch size.
		 */
		const cascadeEffects = cascades?.(tx, rows, input)

		if (cascadeEffects) yield* Effect.all(cascadeEffects, {concurrency: 1})

		return insertedRows
	})
}
