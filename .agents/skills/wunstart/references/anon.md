# Anon identity

Anonymous visitor carries a signed JWS in the `anon` cookie: identity id, birth and issuance times, expiry, and bounded request metadata. Stateless until first meaningful action, then server materialises an `anons` DB row and flips `registered: true`. After that `activities` / `bans` carry FK refs to `anons.id`. At sign-up the row archives via standard cascade. Say Anon, never Guest.

- `createdAt` = identity birth (set once, preserved); `iat` = token issuance (rotates); `exp` = `iat` + `ANON_COOKIE_WEEKS`, refreshed by the re-sign in `verify-anon`. `registered` is a read-cache to skip a query, not state — DB row is source of truth.
- Race-safe: `ON CONFLICT DO UPDATE`; the loser merges its metadata through `appendUniqueBoundedSql`, preserving recency and the 32-entry bound.
- Cookie caps are separate from the DB bound: `ANON_METADATA_COOKIE_CAPS` is sized against the signed-cookie budget enforced by `src/scripts/check-cookie-budget.ts` (the 4 KB browser limit at max payload); DB arrays cap at 32. A new cookie-carried field must join that budget — adjust the caps rather than adding dynamic trimming.
- Schema: `anons` uses `createActiveTable` (row predates conversion): `id`, `tokenCreatedAt`, `ipAddresses`, no `userId`. `anons_archive` adds nullable `userId` (set at conversion) + `usersArchiveId`.
- Conversion (`retireAnon`, in the same tx as user creation): registered anons go through the standard `anons` archive cascade with `extraData: {…, userId}`; unregistered go via `archiveInsert`. Activities/bans re-point to the archive row.
