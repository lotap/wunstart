# Queries + validations

Queries live in `queries.ts`, built with helpers from `db/helpers/query-fns.ts`. Both accept an Effect Schema for input validation and auto-handle parsing + transaction passthrough. Always forward optional `tx`.

- `createPreparedQuery({vSchema, stmtFn})` (default): validated, statement-cached, `sql.placeholder` + `.prepare(name)`. Decoded input must be a plain object. Passing `tx` rebuilds uncached per call — only for use inside a transaction.
- `createQueryFn({vSchema, query: (qx, input) => ...})`: only for dynamic SQL that can't be prepared — e.g. `selectActivityIdsByTarget` (`activities---bans`), whose WHERE is built at runtime from the single narrowed scope instead of a six-way OR with unused placeholders.
`Tx = PgEffectTransaction`, `QueryExecutor = DB | Tx`.

## Placeholder + validation gotchas

- `sql.placeholder('x')` names must equal the validation's Encoded keys. Sometimes deliberately singular while the column is plural: `ipAddress` → `ARRAY[$1::inet]` over an `ipAddresses` column, with the validation renamed via `Struct.assign` to match.
- **Validations describe the STATEMENT INPUT, not the returned row.** `V.Select = pick(['id'])` coexists with `qx.select()` returning the whole row.
- `drizzle-orm/effect-schema`: `createInsertSchema` / `createSelectSchema` (see authoring below); statement outcomes as a `Union` of success/failure variants (see `Insert` in `models/activities/validations.ts`); `PGVerboseInterval` cutoff, `PositiveInt` limit, UUID.
- The query’s `vSchema` is the single input-validation owner: callers convert typed inputs (e.g. `Duration.toMillis`) and let decode reject invalid values instead of duplicating the constraint with an op-side guard.

## Query idioms

- `getColumns(table)` destructure to whitelist `returning` / omit secrets.
- Stored timestamps remain raw on model reads; callers compare them against the captured evaluation time (`evaluatedAt`) using the shared liveness helper. Do not fold multiple states (expired, restored, revoked) into one derived flag.
- A mutation query carrying a captured evaluation time includes `evaluatedAt: DateValue` in its validation; prepared queries bind it with `evaluatedAtParameter()` and query-fn/builder expressions with `evaluatedAtSql(evaluatedAt)`.
- Case-insensitive email: `lower(email) = lower(placeholder)` matching `uniqueIndex(lower(email))`.
- `host(ip)`, `unnest` / `array_agg(DISTINCT host(...))` for displaying IPs. Never for a key: `host()` drops the cidr mask, and ban/activity keys carry it (see `activities---bans/queries.ts`). Aggregate `ip_network` itself when the mask must survive.
- `appendUniqueBoundedSql(col, incoming, 32)` (`query-fns.ts`) for metadata arrays read back with `.at(-1)` (session device/location): plain `DISTINCT unnest` destroys recency, and re-visiting a value must move it to the end. JS twin `appendUniqueBounded` (`array-fns.ts`) — keep ordering and cap semantics aligned.
- Match a foreign-key violation by SQLSTATE (`extractPgCode` in `db/ops/_extract-pg-error.ts` returns `23503`); unique violations use the `UniqueViolation` reason tag, and `extractPgConstraint` returns the violated index/constraint name so an op maps only the constraint that explains its outcome (e.g. `emailLowerUniqueIndex` for a taken restore address) instead of every unique failure in a multi-step transaction. Never classify by the generic `ConstraintError` tag alone — NOT NULL (`23502`) and CHECK (`23514`) must stay internal errors. `extractPgErrorMessage` returns the driver’s generic “Query failed”, not the server’s constraint text.
- `int8` decodes to JavaScript `bigint` through this driver; sum/aggregate helpers keep it as `bigint` (no string conversion).
- `eslint-plugin-drizzle` enforced as errors on your db tree: `enforce-delete-with-where`, `enforce-update-with-where`.

Canonical prepared select — the whole artifact in one place (`sql.placeholder` keys equal the validation's Encoded keys; `.prepare()` suffixed with `labelPrefix = tableName`; `getColumns` destructure keeps secrets out of `returning`/`select`):

```ts
const {passcodeHash, ...nonsensitiveCols} = getColumns(activeTable)
const {id} = nonsensitiveCols

export const select = createPreparedQuery({
	vSchema: V.Select, // statement input only: pick(['id'])
	stmtFn: (qx) =>
		qx
			.select(nonsensitiveCols)
			.from(activeTable)
			.where(eq(id, sql.placeholder('id')))
			.limit(1)
			.prepare(`${labelPrefix}_select`),
})
```

## Calling conventions

- Queries take `(input, tx?)` positionally and return rows: `const [session] = yield* sessionsQueries.select({id})`.
- Archives take `(input, {tx, extraData?})`: `archiveByUser({userId}, {tx, extraData: {usersArchiveId: archiveId}})`.
- Statement names are suffixed per query with `const labelPrefix = tableName` (`` `${labelPrefix}_select` ``, `_insert`, `_select_by_email`).

## Validations authoring

Primitives first, shapes second:

```ts
const overrides = {email: Email, passwordHash: Schema.optional(Schema.NullOr(Argon2Hash))} satisfies RefinementsFor<typeof activeTable>
const selectPrimitive = createSelectSchema(activeTable, overrides)
export const Select = selectPrimitive.mapFields(Struct.pick(['id']))
export const ByEmail = selectPrimitive.mapFields(Struct.pick(['email']))
```

Refine db-inferred types via the `overrides` second arg (`inet` needs manual handling — no automatic IP check); reshape with `pick` (subset) / `omit` (all-but) / `assign` (add or rename keys — renames align validation keys with `sql.placeholder` names) / `evolve` (transform types), nullables with `withNullDefault` / `NullishToNull`.

`IpAddress` deliberately rejects IPv6 zone IDs (`fe80::1%eth0`) and embedded IPv4 with leading-zero octets (`::ffff:1.2.3.04`); Postgres `inet` rejects both with `22P02`. Pure IPv4 leading zeros are rejected too — stricter than `inet`, fail-safe, so an unparseable header value is dropped and the boundary falls through to the socket or fails closed, instead of a 500.

## Naming

Queries are short verbs in a per-model namespace, imported as `* as <model>Queries` (`sessionsQueries`, `sessionsUsersQueries` for `---` dirs). A name is the verb, then whatever the verb does not already say:

- **`select`** alone is by id, full row. Otherwise add projection, state, and predicate in that order: `selectProfile`, `selectActivityIdsByTarget`, `selectFromUnexpiredUnrevokedByUser`, `selectFromOldByCutoff`, `selectUserWithTrustedSourceByEmail` (a `---` join).
- **`insert` / `updateX` / `deleteByX`** for the row operations (`insertOrMergeMany` where the statement upserts), and a domain verb when the point is the effect rather than the row: `rotate`, `revoke`, `upsert`, `extendMany`, `incrementAttempts`.
- **`archive`** prefixes work on the twin: `archiveInsert`, `archiveSelectByActiveId`, `archiveAddVerified`.
- No model name in the fn in a single-model namespace, no `bulk` prefix. Say the name with its namespace: `sessionsQueries.select`, not `selectSession`; `ordersQueries.select`, not `selectOrder`. A `---` join directory has no single default table, so its exports qualify the subject table/model: `insertActivityBanScopes`, `ByManyActivityTargets`, `updateBansForArchivedActivities`; a pure M:N table uses both model table names (`activities_bans` → `insertActivitiesBans`, `InsertManyActivitiesBans`). Cross-model reads name the result entities and predicate (`selectCurrentBansAndExcessiveActivitiesByTargets`, `selectUserWithTrustedSourceByEmail`).

The predicate and state words are the validation vocabulary — `By`, `With`, and `From` mean the same in both files, and a query bounded by an interval is `<verb>ByCutoff`, never `<verb>OlderThan`. A lock read names its predicate like any other: `selectByUsersArchiveIdForUpdate`, not `selectGrantsForUpdate`; `ForUpdate` follows the predicate.

Cascades mirror queries: `archive`, `archiveByUser`, `archiveMany` (via `createArchiveFn` / `createArchiveManyFn`).

Validation exports name the input shape, not the query; the file's `/// INSERT | SELECT | UPDATE | DELETE ///` headers already state the operation. Join-directory shapes also qualify their subject table/model (`InsertManyActivityBanScopes`, `ByManyActivityTargets`, `ByActivityAndArchiveIds`) rather than using a bare `InsertMany` or `By...`.

- **Base shapes.** `Insert`, `Select`, and `Update` are reused by every query whose input is exactly that shape, however many there are — `V.Select` serves every unfiltered select. Naming one per query would copy the schema. A mutation whose input is exactly `ByUsersArchiveId` takes `V.ByUsersArchiveId`; the query’s verb (`markRestored`) is not a shape name.
- **Derived shapes.** A shape that only builds another validation stays private or is inlined (build `Rotate` from the select primitive); export a shape only when a query takes it directly.
- **`By`** names the fields that decide which rows: keys, FKs, and range boundaries (`ByEmail`, `ByUser`, `ByEmailAndEntityId`, `ByCutoff`).
- **`With`** names a field the caller must prove or carry, not one that finds the row. `WithPasscode` finds the row by `id` and guards it with the hash; the hash stays `With` even though it sits in the `WHERE`, because the row is not found by it.
- **Verbs** stay for a mutation whose remainder is a field rather than a predicate: `Rotate`, `ExtendMany`, `InsertMany`, `UpdatePasswordHash`, `UpdateEmail`, `Upsert`. Test: delete the operation word — if the rest still says which rows these are, drop it; if it is only a column, keep it.
- **Prefixes and cardinality.** `Archive` marks the twin (`ArchiveInsert`, `ArchiveAddVerified`); `Many`/`Single` separates shapes that differ only in how many values they carry — array length (`InsertMany`, `ExtendMany`) or populated target dimensions (`ByManyActivityTargets` / `BySingleActivityTarget`). A lone array shape is still `InsertMany`; `Insert` is the single-row shape. This is input cardinality: a select that returns many rows is still `selectByX`. When an array shape’s primary invariant is a collection property, name that property in the shape name and put the full `.check()` rule in its error message rather than forcing every condition into the name.

One concept keeps one name across models: a cutoff boundary is `ByCutoff` whether the query selects or deletes.

**Review pass.** Names are not linted. Before the full check, read every query and validation export with its namespace: drop the model noun, name every non-id predicate, reuse base shapes, end array shapes in `Many`, and export only shapes a query takes directly.

Model files stay self-contained — per-file import rules live in Module anatomy (`SKILL.md`); naming below.
