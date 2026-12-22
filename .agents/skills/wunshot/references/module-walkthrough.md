# Adding a domain

`apiCalls` and `subscriptions` below are worked examples, not repo code: the domains are invented, every construct is a verified repo pattern. Sibling refs teach the mechanics; this file teaches the decisions, in order.

## Entity or event stream?

- **Append-only analytics** (logins, API calls): `createActiveLogTable` + `createArchiveLogTable` twins, `createArchiveManyFn` for batched expiry, and a retention system op using `runArchiveRetentionBatches` (`ops/system/_archive-retention.ts`) over `archiveManyOldByCutoff` (bounded retry in a fresh transaction, clean stop after an exhausted race). Sketched below.
- **State with a lookup key** (feature flags, API keys): entity twins, a unique index on the key via the factories' third arg (`extraConfig: (t) => [uniqueIndex(...)]`), and a prepared select-by-key (statements are cached by `createPreparedQuery`, so the hot path never re-prepares).
- **Externally-owned state** (subscriptions, OAuth grants): entity twins + the provider's ID as plain `text()`, synced by webhook. Worked in the subscriptions example below.

## Stream sketch: `apiCalls` (analytics)

Log twins carry `id` + `timestamp` (no `createdAt`/`updatedAt`); active-only defaults stay active-only (cf. `weight`'s `default(1)`):

```ts
export const tableName = 'api_calls'

export const activeTable = createActiveLogTable(tableName, {
	userId: uuid().references(() => users.id),
	route: text().notNull(),
	statusCode: smallint().notNull().default(200),
})

export const archiveTable = createArchiveLogTable(`${tableName}_archive`, {
	userId: uuid().references(() => users.id),
	usersArchiveId: bigint(ARCHIVE_ID_CONFIG).references(() => usersArchive.archiveId),
	route: text().notNull(),
	statusCode: smallint().notNull(),
})
```

Expiry + retention per the decision-tree leaf above; if the stream FKs a core model, the core-extension step below still applies.

The retention system op delegates its batch loop and error policy to `runArchiveRetentionBatches` (`ops/system/_archive-retention.ts`), supplying the batch size and a `(limit) => archiveManyOldByCutoff({cutoff, limit})` action. Each batch attempt runs in the transaction owned by the archive call, so a retry starts fresh. The helper retries up to twice on rollback-guaranteed Postgres errors, `ArchiveCountMismatchError`, and a parent-moved `23503` foreign-key violation; after retries are exhausted, a raced batch or parent-moved `23503` stops the current run cleanly, `ArchiveNotFoundError` is the normal empty end, and every other error propagates and fails the job. Keep `23503` out of `retryTransientOrArchiveRace`: it is retryable only for these retention archives. Purge jobs (`purge-auth-attempts`, `purge-restore-grants`) have no archive transaction or archive-race errors and keep their own `retryTransientDb` loop.

## Worked example: `subscriptions` (Stripe-style)

Five files in `db/models/subscriptions/`. Only the new-pattern lines are shown; the base shapes come from the recipe in `references/tables-archive.md`.

`schemas.ts` — lazy FK to users, provider ID with a unique index, status as free-form text (growing set, never an enum):

```ts
export const tableName = 'subscriptions'

const baseCols = {
	userId: uuid().references(() => users.id),
	providerSubscriptionId: text().notNull(),
	status: text().notNull(),
	currentPeriodEnd: timestamp(TIMESTAMPTZ_CONFIG).notNull(),
}

export const activeTable = createActiveTable(tableName, baseCols, (t) => [
	uniqueIndex('subscriptions_provider_id_unique').on(t.providerSubscriptionId),
])

export const archiveTable = createArchiveTable(`${tableName}_archive`, {
	...baseCols,
	usersArchiveId: bigint(ARCHIVE_ID_CONFIG).references(() => usersArchive.archiveId),
})
```

Archive-twin FK mirror rule (see the recipe in `references/tables-archive.md`): every `xId` FK gains an `xArchiveId` alongside the nullable original, so erasure/re-pointing can null the original while the archive row keeps attribution.

`validations.ts` — `RefinementsFor<typeof activeTable>` / `<typeof archiveTable>` overrides for what the primitives get wrong (same shape as `email-verifications`).

`queries.ts` — `labelPrefix = tableName`, `.prepare()` suffixed per query. Two domain queries beyond the recipe:

- `selectByProviderId` (the webhook's lookup — prepared, cached).
- `updateStatusIfMatches`: a compare-and-set `UPDATE … WHERE id = $id AND status = $expected`, modeled on `updatePasswordHashIfMatches`. Webhook handling must never read-then-blind-write: concurrent events for the same subscription race, so the select may be stale — the update itself must be the CAS.

`cascades.ts` — `createArchiveFn({selectFn, activeTable, archiveTable})` plus the per-user variant the core-extension step calls:

```ts
export const archiveByUser = createArchiveFn({
	selectFn: queries.selectByUser,
	activeTable,
	archiveTable,
})
```

(`deleteGuard` is an optional extra guard ANDed into the delete for columns the caller races on — e.g. `passcodeHash` in `email-verifications/cascades.ts:19`. Never guard on `id`: the machinery already deletes by selected-row ids.)

`consts.ts` — only if ops or other models import it (user-facing copy belongs in the narrowest messages file, not here; a shared `TRIAL_DAYS` belongs here, not in the op).

## Core-extension step: re-point the owner's cascades

Adding a domain that FKs a core model (here `users`) is half the job. The other half is editing that model's `cascades.ts` — otherwise the owner's delete fails loudly on the FK instead of cascading. Two cases, both visible in `users/cascades.ts`:

- **Child with its own per-user archival** (sessions pattern): call it with `extraData`, tolerating the empty case:
  ```ts
  subscriptionsCascades
  	.archiveByUser({userId: id}, {tx, extraData: {usersArchiveId: archiveId}})
  	.pipe(Effect.catchTag('ArchiveNotFoundError', () => Effect.void)),
  ```
- **Child that stays queryable** (activities/bans pattern): re-point in place, plus sweep its archive twin last so rows archived before the deletion keep attribution:
  ```ts
  tx.update(subscriptions).set({usersArchiveId: archiveId, userId: null}).where(eq(subscriptions.userId, id)),
  // …alongside the other sweeps:
  tx.update(subscriptionsArchive).set({usersArchiveId: archiveId, userId: null}).where(eq(subscriptionsArchive.userId, id)),
  ```

Subscriptions takes the first form (its rows archive with the user). The FK blocking the delete is the forcing function — see `Why archive pairs` in `references/tables-archive.md`.

## Webhook op: `syncSubscription`

Webhooks are system ops — no caller identity, provider-verified payload:

```ts
const genericFailureOutputMessage = 'Something went wrong. Please try again.'

const _syncSubscription = Effect.fn('syncSubscription')(function* ({providerSubscriptionId, status, currentPeriodEnd}: {…}) {
	const [sub] = yield* subscriptionsQueries.selectByProviderId({providerSubscriptionId})
	if (!sub) return yield* opsFailure({failureCause: 'SUBSCRIPTION_NOT_FOUND', message: genericFailureOutputMessage})
	// idempotency: unique provider ID makes redelivery a lookup hit;
	// CAS makes concurrent events converge instead of clobbering
	return yield* subscriptionsQueries.updateStatusIfMatches({id: sub.id, expected: sub.status, status, currentPeriodEnd})
})

export const syncSubscription = createSystemOpsFn({fn: _syncSubscription, label: 'SYSTEM_SYNC_SUBSCRIPTION'})
```

(`createSystemOpsFn` defaults `ipAddress` to `SYSTEM_OPS_IP` (`'0.0.0.0'`); see `archive-old-activities` for the full system-op shape and `ops/system/_archive-retention.ts` for its batched retention loop.)

## Cross-domain read: `subscriptions---users/`

Alphabetical `---` dir; a read-only join may hold queries + validations only, while a join model may also own schemas/join tables, shared enums, and cascades (`models/activities---bans/`). Namespace and join rules per `Naming` in `references/queries-validations.md`.

## Time- and concurrency-sensitive writes

Before coding a deadline, allowance, expiry, or race-sensitive write, settle two things explicitly: which time domain the timestamp belongs to, and who owns the state the write checks.

- **History time vs evaluation time.** Audit timestamps, ordering fields, and retention cutoffs describe when a fact occurred or what history is being swept; write them with database transaction time (`now()` defaults and updates). Deadlines, allowances, and "still active" checks enforced by the database use an evaluation time captured from the database after the claims for that evaluation are held. Deadline expiry has one exclusive boundary everywhere: a stored deadline is live only while `expiresAt > evaluatedAt`; equality is expired. Stateless tokens and display formatting use their own verifier/actor clock, never database guards. Never push an application or provider clock into a stored deadline or guard.
- **Claim, then capture one evaluation time.** Every mutation uses two phases. First, claim ownership of all state the write can touch: predicate-free `FOR UPDATE` for existing rows and shared transaction advisory locks (`db/helpers/lock-scopes-fns.ts` helpers) for missing rows, sets, and aggregate targets, in deterministic order. Claim queries carry no time predicates and no derived liveness flags. The helpers in `db/helpers/evaluated-at-fns.ts` and `db/helpers/lock-scopes-fns.ts` encode the order: `lockScopeKey` and `lockScopes` for advisory claims (each op names the logical scopes it owns), row-lock queries for existing rows, `claimAndCaptureEvaluatedAt` to capture time after a claim, and `captureEvaluatedAt` for later captures. Pass that timestamp explicitly as `evaluatedAt` to every read, guard, and write in that evaluation. Do not embed `statement_timestamp()`/`clock_timestamp()` in mutation guards or recompute time in separate statements. A single post-claim write statement whose own statement time is the entire evaluation may use that statement time as `evaluatedAt`; if a later step can wait on another lock, claim earlier or capture a fresh `evaluatedAt` after the wait. Every wait after capture needs a prior claim or post-wait revalidation: claim every lock or constraint a later write can wait on — conflict targets, unique indexes, foreign keys, cascades, and maintenance writers — or revalidate the write’s time-dependent condition with fresh database time after that wait. Multi-row claims and maintenance updates use deterministic lock order; a maintenance writer that waited on a row recomputes its matched rows against the post-wait row version instead of reusing a pre-wait snapshot.
- **Lock order spans operations.** A claim is not private to one transaction’s statement order: implicit FK `KEY SHARE` locks from child writes count as claims. Order shared-table locks globally across every writer: parent/entity rows (or the child insert that takes their FK locks) before dependent rows such as bans; removal and restoration cascades lock the entity or archive row before updating bans. Never hold a dependent row lock while waiting on a parent/entity row another writer takes first. Include implicit FK, cascade, and maintenance paths when modeling wait cycles.
- **Read-only checks are hints.** An entry or admission query that cannot wait may use one statement-scoped database time or a captured `evaluatedAt`, but it never authorizes a write. The mutation repeats the evaluation after its claims, against its own `evaluatedAt`.
- **Session authorization is entry-time.** Once the Session row is locked and found live, later waits on other rows do not re-run session expiry or absolute-cap checks (accepted residual); concurrent sign-out or revocation remains serialized by the Session row lock.
- **Audit checklist for time-sensitive writes.** Verify: (1) restore-grant deadlines stay asymmetric by kind (`CURRENT` uses `RESTORE_WINDOW` from removal; `ANCHOR` preserves the archived recovery anchor deadline); (2) every wait after capture has a prior claim or post-wait revalidation, and maintenance writers recompute matched rows against the post-wait row version in deterministic lock order; (3) lock order matches across operations, including implicit FK/cascade locks — parent/entity rows or the child insert that locks them before dependent ban rows, never waiting on a parent while holding its dependent row; (4) expiry is exclusive everywhere (`expiresAt > evaluatedAt` live; equality expired), including bans; (5) session authorization stays entry-time after the Session row is locked live.
- **Writes decide from owned state.** Compare locked row timestamps against `evaluatedAt`; guards, branches, and written timestamps in the same evaluation all use that `evaluatedAt`. Never re-read flags to recover after a wait, run a reclassification pass, or combine stale and fresh observations. If a guard misses, roll back/retry or return the guarded failure.
- **Serialize shared evaluations.** When an evaluation aggregates rows or writes shared derived state, concurrent transactions must serialize on the logical subject before reading the aggregate — including when no row exists yet. Use the shared advisory-lock helper with deterministic key names and sorted order so overlapping evaluations cannot deadlock. A fresh query alone does not serialize concurrent writers.
- **Condition the final action; do not compensate.** Optional dependent rows or actions that depend on a deadline or precondition belong in the final conditional write using the same `evaluatedAt`, not in an earlier write followed by a cleanup check. Perform post-commit effects only from state the final write confirmed.
- **Snapshots must match deletions.** Before archiving or copying rows that concurrent writers can mutate or attach children to, either claim those rows so writers wait until the copy and delete complete, or make the delete re-check every mutable condition the snapshot depends on and roll back/retry on mismatch. Prefer the same claim-then-write shape as other evaluations.
- **Name what cannot be atomic.** External delivery, timers, and responses happen after commit. State the accepted residual explicitly instead of implying stronger guarantees.

## Foreign-integration checklist

- Secrets in env or consumer layers only, never columns.
- Provider IDs as plain `text()` + unique index; provider enums as free-form text.
- Webhooks as system ops (`SYSTEM_` label), idempotent by unique external ID + CAS.
- Dates via database time (`now()` defaults and updates), never provider clock math (ingesting the provider's absolute timestamps, e.g. `currentPeriodEnd`, is fine; don't compute durations from the app clock). For deadlines, allowances, and race-sensitive writes, apply `Time- and concurrency-sensitive writes` above.
- No `relations()`; no enums for sets the provider can extend.
