---
name: wunshot
description: |
  Portable Drizzle + Postgres + Effect database-module system. Use when finding/installing wunshot core modules (via Shadcn) or writing custom modules: tables, queries, validations, cascades, archive pairs, ban/activity references, auth attempt allowance and denial policy, auth module contract, Effect ops with activity logging, or comment voice for module and op files. Applies to any host project, regardless of frontend, runtime, or tree layout. Routing, middleware, cookies, and transport wiring belong to your app — this skill covers only the portable DB modules.
---

# Wunshot

Collection of copy-paste database modules (schemas + queries + validations + cascades + ops) on Drizzle ORM + Postgres + Effect.

Paths are shown rooted at your database directory (`db/`); if your tree nests it deeper (e.g. under `src/`), prepend accordingly. Imports shown as `db/…` resolve via your project's path alias (or relative imports). Map script names to your equivalents. The invariants are the module-internal structure (`<domain>/{schemas,queries,validations,cascades,consts}`), the factory/helper contracts, and the op shape — those travel unchanged. Use your project's domain vocabulary in copy and code names.

## Branch chooser

Read only what the task needs:

- New domain from scratch, external-service integration, extending core models, entity-vs-event-stream choice: `references/module-walkthrough.md`
- Tables, factories, archive pairs, column gotchas: `references/tables-archive.md`
- Prepared queries, query fns, validations, naming, drizzle gotchas: `references/queries-validations.md`
- Op skeleton, `opsFailure`, labels, retry, hashing order, error contract: `references/ops-contract.md`
- Auth module composition + db-side invariants (eviction, email service, sudo, denial weight): `references/auth.md`
- Weight routing, subject ban scopes, activity scope attribution join tables, lean subject-scoped bans (no policy engine or linked risk), app-facing ban-state and ban-scope-weight reads, auth attempt allowance (including ACCOUNT), denial classes, network-keyed IP scope, array references: `references/bans.md`
- Comment voice, policy-map comments, IDE-hover docs: § Philosophy below

New module: start at `references/module-walkthrough.md`, then tables-archive → queries-validations → ops-contract as needed.

## Hard rules

- **Never `pgTable` directly.** Use factories in `db/helpers/table-fns.ts` (all wrap `snakeCase.table`). Linted by `wunshot/no-pgtable-direct`.
- **Effect Schema only.** No zod, no valibot. Bridge via `drizzle-orm/effect-schema`. Linted by `wunshot/no-zod-valibot`.
- **Every table that records a fact has an active + archive pair.** Deletes move rows, never hard-delete audit data. Append-only event streams use the log factories (`createActiveLogTable`, e.g. `activities`); entities use the regular ones. Two no-twin exceptions are swept instead: a derived count (no fact of its own; its presentations are already Activities) uses the composite-key `snakeCase.table` shape, while an expiring capability (no lasting fact beyond its user archive row and removal activity, e.g. `user_restore_grants`) is active-only and hard-deleted by a bounded system purge after its retention window; see `references/tables-archive.md`.
- **Never catch `ArchiveCountMismatchError` inside a transaction or cascade body.** It means a concurrent archive won the delete; catching it commits the loser’s duplicate archive insert. Let it roll back and retry (`retryTransientOrArchiveRace`); catch it only outside an archive call that owns its transaction. Linted by `wunshot/no-catch-archive-count-mismatch-in-tx`; see `references/tables-archive.md`.
- **Denials never carry `failedCredential`.** Pass email as `meta: {credential}` for audit only. Linted by `wunshot/no-failed-credential-in-denial`.
- **`USER` bans are product-action restrictions, never auth gates.** Auth pre-checks supply only the IP/credential/Anon targets a flow guards and never include the User ban target; auth activity may carry a `userId` identity column without a `USER` attribution row, never sets `countTowardUserBan: true`, and refresh checks IP only. Authenticated credential ops use the `ACCOUNT` auth attempt allowance. Activity weight counts toward a scope only when listed in its `activity_ban_scopes` attribution rows (logging omits `USER` by default); product ops opt in with `countTowardUserBan: true` and use `getBanStates` / `assertNotBanned` / `getBanScopeWeights` (`db/ops/bans/`) with an explicit non-empty `scopes` list. `getBanStates` returns restricted selected states only (empty when none) and `assertNotBanned` returns an empty array on success; `getBanScopeWeights` takes a required `lookback: Duration` and sums activity weight in the active `activities` table over that lookback from the database clock, with no threshold, fixed window, or archive lookup. Bans record scope, target, expiry, total weight, and evidence arrays only; logging extends any active ban for an implicated scope and creates one when attributed window weight crosses the threshold, with no policy matching or linked risk. See `references/bans.md`.
- **Model `consts.ts` stays dependency-free.** No runtime imports (type-only imports are erased and stay allowed); a value that needs a runtime import is not a constant — compute it where it is used. Linted by `wunshot/no-consts-imports`.
- **`sql.raw` / `sql.identifier` take only static text through direct drizzle `sql` imports.** Static arguments are any literal (strings plus other literal values), static templates/concatenations, TS casts/unwrapped expressions of those, imported identifiers (any import binding is treated as opaque static), or module-level `const` bindings whose initializer chain resolves to static text. Direct const aliases and direct object destructuring of `sql` (including nested property paths) stay direct routes, as do namespace imports (`import * as drizzle`) and literal `await import('drizzle-orm')`; static computed keys resolve to the direct method and are argument-checked, while a dynamic computed key on a method, namespace, or unresolvable computed destructuring key routes `sql` indirectly and is rejected (a dynamic key on `sql` itself reports the dynamic-computed call). Sequence callees classify by their final expression. Non-const/reassigned bindings, assignment writes (including object destructuring assignment targets), `.call`/`.apply`/`.bind` route indirectly. Member expressions, calls, and local variables are not static. Never pass a request value; wrappers/re-exports, `require`/nonliteral loading, parameters, holders, conditionals, function returns, array destructuring, and `.bind`-fed/spread aliases beyond the const surface are outside the lint backstop and review-enforced — keep the `sql` import direct. Linted by `wunshot/no-dynamic-sql-fragment`; unrelated `raw`/`identifier` functions and unresolved receivers are out of scope.
- **`failureCause` and activity `label` stay free-form text.** Deliberate maintenance decision; do not “fix” into enums. Control flow uses the tagged error class, never the cause string: a caller that recovers from a specific failure declares an outcome class and catches it by tag or `Schema.is`.
- **Ops ship here; server functions do not.** Effect ops, no HTTP/cookies. Cookie handling, routing, and op call sites live in the consumer (your app's router/server layer).

## Module anatomy

Each domain lives in `db/models/<domain>/`:

| File | Purpose |
| ---- | ------- |
| `schemas.ts` | Table definitions via factories. Your drizzle-kit `schema` glob must cover `models/**/*(schema|view)s.ts` under your db root — don't name any other file `*schemas.ts` |
| `views.ts` | Postgres views, only if a domain needs one. Same file-level contract as `schemas.ts` (location, naming, imports, comment voice) — but not factory twins |
| `queries.ts` | Prepared queries via helpers |
| `validations.ts` | Statement-input schemas via `drizzle-orm/effect-schema` |
| `cascades.ts` | Archive/delete cascade logic |
| `consts.ts` | Domain constants, when ops or other models need them shared (optional) |

Ops live in `db/ops/<domain>/` — see `references/ops-contract.md`.

**Auth ops layout:** `strategies/` = authentication/reverification mechanisms; `tokens/` = credential formats, minting, verification, and policies; `sessions/` = session-row lifecycle; `users/` = user-record/account-field ops; `anons/` = anon-row lifecycle. Root holds shared auth infrastructure only: hasher keys/pre-auth/hashing config, auth layer, attempt allowance, session-generation and account-change gates, passcode retirement, numeric/pre-auth helpers, consts, messages, and user-agent. A strategy folder is for a sign-in or reverify mechanism, not every op that touches that field. A token op that touches no entity row stays in `tokens/`; the entity folder owns ops that read, write, or archive the row. The independent `bans/` domain owns ban cooldown copy (`ban-cooldown.ts`), ban messages (`messages.ts`), penalty math (`penalty-time.ts`), and the app-facing `getBanStates` / `assertNotBanned` / `getBanScopeWeights` helpers; auth ops import its helpers rather than owning them.

Export contract: `tableName`, `activeTable`, `archiveTable` (+ internal `baseCols`, never exported); no barrel files or forwarding re-exports under `models/` or `ops/` — every symbol has one home, and a move updates its consumers; linted by `wunshot/no-reexport`; `.ts` extensions on relative imports. First reads: `models/email-verifications/` (FKs, unique indexes, archive mirrors in one small module), `ops/auth/users/remove-user.ts` (sudo check, pre-check, cascade orchestration in one op).

Import rules (model files stay self-contained):

| File | Imports from |
| ---- | ------------ |
| `schemas.ts` | `drizzle-orm`, `drizzle-orm/pg-core` column builders, `db/helpers/column-config.ts` + `table-fns.ts`, `./consts.ts`, related models' `schemas.ts` |
| `validations.ts` | `drizzle-orm/effect-schema`, `effect`, `RefinementsFor` from `db/helpers/types.ts`, shared refinements from `db/helpers/validators.ts` (+ client-shared shapes from your app's shared validators), `./schemas.ts` |
| `queries.ts` | `drizzle-orm` operators, `createPreparedQuery` / `createQueryFn` from `db/helpers/query-fns.ts`, `./schemas.ts`, `./validations.ts`, `./consts.ts`, `./views` (when the model has one), helper types/validators/ip-network when needed (+ connected models' schemas/validations/consts in `---` dirs) |
| `cascades.ts` | `drizzle-orm` operators, `effect`, `createArchiveFn` / `createArchiveManyFn` from `db/helpers/archive-fns.ts`, `createRestoreFn` from `db/helpers/restore-fns.ts`, `./queries.ts`, `./schemas.ts`, `./consts.ts`, `./validations.ts` (+ other models' schemas/cascades for re-pointing and `---` queries for cross-model updates) |
| `consts.ts` | — (dependency-free `UPPER_SNAKE` model constants; any layer may import them) |

`consts.ts` is a dependency-free value module: it has no runtime imports, and any layer may import it — client components, email templates, and docs included. A value that needs a runtime import is not a constant; compute it where it is used.

Cross-domain joins use `---` dirs, alphabetical (`activities---bans`): they may hold join tables, shared enums, queries, validations, and cascades. A join table belongs in the join directory when a normalized association is warranted; a shared enum may live in its `schemas.ts` (e.g. `banScopes`, `attributedBanScopes`). A pure many-to-many link table is named after both model tables in directory order (`activities_tags`); a join-directory table that associates one model with an enum, scope, or payload is named for the fact it stores instead (e.g. `activity_ban_scopes`), and still exports `tableName`, `activeTable`, and `archiveTable` like a model schema. Never add `relations()` calls — the Drizzle init (`db/index.ts`) carries no schema object, so the relational Query API is unavailable; cross-model reads go in `---` dirs with explicit joins.

Top-level `db/helpers/` serves all models: `table-fns.ts` (table factories), `query-fns.ts` (`createPreparedQuery` / `createQueryFn` + query SQL fragment helpers), `archive-fns.ts` (`createArchiveFn` / `createArchiveManyFn` + archive errors), `restore-fns.ts` (`createRestoreFn` + `RestoreNotFoundError`), `column-config.ts` (shared Drizzle column options: `TIMESTAMPTZ_CONFIG`, `ARCHIVE_ID_CONFIG`), `types.ts` (cross-module type aliases: `Tx`, `QueryExecutor`, …), `validators.ts` (shared Effect refinements: `IpAddress`, `Argon2Hash`, …), `array-fns.ts` (pure array helpers: `appendUniqueBounded`).

**Constants placement:** choose by ownership, not by whether the value is a constant. Shared schema/column options (Drizzle `mode`, `withTimezone`, …) live in the shared column-config module (`db/helpers/column-config.ts`). Domain constants live in the nearest `consts.ts` scope containing every consumer (`models/<domain>/`, `ops/<domain>/`, or a subscope such as `ops/auth/<subscope>/`); a cross-scope constant stays at the domain root. The type follows the consumer: a value JS date math consumes is a number with the unit in the name (`REFRESH_GRACE_SECONDS`, `SESSION_EXPIRATION_DAYS`); a value only SQL consumes is a Postgres interval string named for its role (`AUTH_ATTEMPT_WINDOW`, `PASSCODE_EXPIRATION`), so the unit travels with the value and a threshold derived from it stays unit-agnostic; a value consumed by both JS and SQL uses one canonical number with the unit in the name, and any SQL interval string is derived from it (e.g. `PENALTY_INTERVAL_INITIAL_SECONDS` / `PENALTY_INTERVAL_MAX_SECONDS` with derived `PENALTY_INTERVAL_INITIAL` and `PENALTY_EXPONENT_GUARD` in `models/bans/consts.ts`). For example, `SUDO_EXPIRATION_WINDOW` stays at the auth root, the passcode attempt and send limits live in `strategies/email/consts.ts` while the passcode lifespan lives in `models/email-verifications/consts.ts` (a column default reads it, and a model never imports from `ops/`), and token lifetime lives in `tokens/consts.ts`. A value that is a cross-layer contract or carries behavior gets its own named helper (e.g., `ip-sentinels.ts`), never `consts.ts`.

**Messages placement:** a reader-facing message lives in the narrowest messages file that contains every module that emits it. A domain’s shared file is `db/ops/<domain>/messages.ts` (for example `BAN_COOLDOWN_GENERIC_MESSAGE` in `db/ops/bans/messages.ts`); ops-root modules shared across domains use `db/ops/messages.ts` when one is needed; client-imported copy lives in `isomorphic/<domain>-messages.ts`; a scope-internal file is `_messages.ts` (`db/ops/auth/strategies/email/_messages.ts`, `db/ops/auth/strategies/password/_messages.ts`, `db/ops/auth/tokens/_messages.ts`, `middleware/_messages.ts`). `_` is a boundary directive, not a statement about current importers: only same-directory modules may import it. If a consumer outside the directory needs a message, promote that message to the nearest shared `messages.ts` instead of reaching in. Copy emitted across subfolders or by a domain-root module lives in the domain root `messages.ts`. Promote to the common parent when a second scope needs the message; the first message in a scope creates its file. Audit causes, parameter guards, internal state-error text, and log text are diagnostics and stay at the branch. Strings the client imports for recognition or display live in the host’s `isomorphic/<domain>-messages.ts`.

**Helpers placement and naming:** name a helper module by what it exports, not by the domain it touches. Callables and factories → `<domain>-fns.ts`: query/prepared-query factories and query SQL fragments → `query-fns.ts`; archive factories, archive errors, and cascade machinery → `archive-fns.ts`; table factories → `table-fns.ts`; pure array utilities → `array-fns.ts`. Values and schemas keep the plain noun: column options → `column-config.ts`; schema refinements → `validators.ts`. Type aliases only → `types.ts`. A cross-layer contract gets its own named module (e.g., `ip-sentinels.ts`). Do not create a `funcs.ts` or other catch-all: if a new helper does not fit a named module, name the module after it.

## Installing

In this repo the modules already live under `src/db/` — the install story below applies to a new host project. Core modules install via Shadcn from the `wunshot` registry. Install `init` first — every domain module imports `helpers/`:

- `init` → `db/helpers/*` (factories, query/archive helpers, shared column config/types/validators) + `db/index.ts` + drizzle config. `db/index.ts` ships connection resolution for its home runtime — adapt it (your connection string/layer), don't copy it verbatim. Keep its contract: `export class DB` and `dbLayer`, a lazy `PgClient.layer` over `DATABASE_URL` or the Hyperdrive binding (no eager connection on layer build).
- Domain items → `db/models/<domain>/` + `db/ops/<domain>/` (map `db/` to your tree). No registration step: the drizzle-kit glob auto-discovers `*schemas.ts`, and twins migrate together. Installing ops also needs the shared machinery at `db/ops/` root: `ops-error.ts`, `_create-ops-fn.ts`, `_logging.ts`, `_retry.ts`, `_extract-pg-error.ts`, `_current-bans-and-excessive-activities.ts`, `rate-limit-error.ts`, `auth-attempt-allowance-error.ts`, plus the `bans/` domain (`penalty-time.ts`, `ban-cooldown.ts`, `messages.ts`, and the app-facing `getBanStates` / `assertNotBanned` / `getBanScopeWeights` helpers when product code gates actions). Its import closure reaches further — `_logging.ts` pulls `models/{activities, activities---bans, anons, bans, users}` + `ops/bans/penalty-time.ts`; `ops-error.ts` pulls `models/activities/{consts,validations}`; `bans/` pulls `models/activities---bans/queries.ts` plus its wait/penalty/message modules. The closure is whatever the installed ops import, not the names in this bullet: typecheck after installing and add every missing module. `service-bindings.ts` is host Cloudflare code, not portable — keep the `HashingStub` tag, implement its layer for your runtime. Auth ops also import host-side modules — for example `#/isomorphic/auth-messages.ts` (the client-matched session copy), `#/isomorphic/validations/auth.ts`, and `#/email/service.ts` with its templates; keep those modules or repoint the imports.
- npm deps: `drizzle-orm` (includes `drizzle-orm/effect-schema`), `effect`, `@effect/sql-pg`, `pg`, `jose` (auth token signing/encryption); dev: `drizzle-kit`, `@types/pg`

## Verifying

New/changed module, in order:

1. `drizzle-kit generate` after any schema edit (twins migrate together), then `drizzle-kit check`.
2. Typecheck (`tsgo --noEmit` / `tsc`).
3. Lint, including the shipped `wunshot` plugin rules. The plugin ships with `init`; register it as an oxlint `jsPlugin` and enable its rules (adapt the config shape to your linter).
4. Execute: run the op (scratch script or studio) — insert a row, archive it, confirm it moved to the archive twin.

Map each to your project's script names; no product tests ship with the modules. Host wiring gates (`check:cookies` for cookie budgets, `check:token-pair` for token-secret parsing, access/refresh pair binding, per-purpose token secrets, and refresh-grace round-trip) run alongside your project's checks; see the wunstart skill for the host-side commands.

Before the gates above, run the naming pass in `references/queries-validations.md` § Naming; it is not linted.

## Philosophy (the wunshot way)

Ship-first, scale-later: everything a new project needs to handle its first users. Easy to start (no structuring decisions left to make), easy to learn (organized, readable, repeatable), easy to eject (copy-paste modules you own — no lock-in).

MORV: Model (migrations, connections, queries) + Operation (business logic, composes queries, formats responses; errors bubble to the op, the op owns handling) + Router (HTTP, cookies, redirects — outside wunshot, owned by the consumer) + View. The op/router split keeps wunshot frontend-agnostic and answers "where does this logic go".

- Repeated code beats early abstractions; optimize for deletion (whichever solution is easier to remove wins).
- Validate then database: malformed input dies before connections open.
- Server-side processing over DB functions (portable, scales horizontally); exception: dates via DB `now()` (timezone/latency consistency).
- Casing: files `kebab-case`; columns `snake_case` SQL / `camelCase` TS; types + validations `PascalCase`; exported consts + env `UPPER_SNAKE`; everything else `camelCase`.
- Comment voice: `/// SECTION ///` banners divide model files (`PRIMITIVES` / `INSERT` / `SELECT` / …). `/** */` documents a declaration or a statement-attached invariant — IDE hover where VS Code attaches it; a concise description is useful even when it restates the signature, so keep it accurate. `//` for local explanation or `// SAFETY:` proof; verbosity is fine, but don’t restate a policy map, weight, or closed set that can drift — point to the owner. The exception is a point-of-use explanation of an arbitrary constant’s non-obvious consequence; keep it with the constant and update it with the owner. `{@link Symbol}` for cross-refs.
Project Effect conventions take precedence over vendored `effect` / `effect-ts` skills.
