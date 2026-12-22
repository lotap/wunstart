# wunstart

The vocabulary below is the built app’s glossary: the words to use in copy and code names, starting with the terms the kit ships. **Extend it with your product’s domain language as you build.** Implementation mechanics live in the wunshot and wunstart skills; add a term here only when it shapes how the product or its code is named or described.

## Language

**Anon**:
A visitor with no account. Carries a durable anonymous identity, and becomes a User at sign-up.
_Avoid_: Guest

**Audience**:
Which surface a page serves: `external` for marketing, landing, and auth pages; `internal` for the signed-in app and developer docs. Route metadata declares it, and the root shell chooses the matching header and footer. The home route is adaptive: external for Anons, internal for Users. An unmatched URL resolves as adaptive for its 404; a not-found or error thrown inside a matched route keeps that route’s audience.
_Avoid_: Surface, chrome

**User**:
A person with an account: the identity behind sign-in and one Ban subject. Code and models say User; product copy may say “account”.

**Session**:
A single sign-in for a User, backed by a refresh/access token pair. The unit of revocation: signing out all ends every Session.

**Sudo**:
A short-lived privileged window unlocked by re-entering credentials. Code says Sudo; copy says “reverify”.

**Op**:
The unit of business logic in `src/db/ops`, invoked from server code through `runOp`.

**Activity**:
An append-only security log entry written by an Op: outcome, weight, IP, and credential.

**Weight**:
How strongly an Activity counts toward a Ban; a wrong password and a rate-limit denial carry different weight.

**Attributed scope**:
The Ban subject scope an Activity’s Weight counts toward, recorded as join rows in `activity_ban_scopes` (archived with the Activity). Archived targets retain their active subject scope when attributed — an `anonsArchiveId` target stores `ANON`, and a `usersArchiveId` target stores `USER` only when the op opts in with `countTowardUserBan: true` (otherwise only IP/credential/Anon) — while `ARCHIVED_*` is a Ban-row scope. Authentication Activity omits `USER` attribution by default; product Ops opt in with `countTowardUserBan: true` when their Activity should contribute to a User Ban.

**Ban**:
A temporary block on one subject scope — IP network, failed credential (the email the attempt claimed), Anon, User, or an archive twin — once weighted Activity attributed to that scope crosses the threshold within a window. A Ban records scope, target, expiry, total Weight, and evidence arrays only; logging extends any active Ban for an implicated scope, with no policy matching.

**Ban state**:
The current restriction state for one selected product-ban scope — an active Ban or an over-threshold Activity candidate — returned by `getBanStates`. Each scope is evaluated independently; product Ops map the state to their own response.

**Product-action restriction**:
What a User Ban means in this baseline: authentication, sessions, reverify, account changes, and reactivation never enforce it. Product Ops check the app-facing ban helpers and choose their response — block an action or return a limit/quota message.

**Auth attempt allowance**:
The fixed number of credential presentations or signed-in account credential requests one target — a client network, a claimed email, or a signed-in User account — may make per window. It bounds hashing, sending, and verification work; unauthenticated passcode requests are outside it and bounded by request lanes and send weight. It is not a Ban, which failure Weight still decides. The network allowance is the durable backstop. When the allowance is exhausted, the request is denied before hashing or sending.
_Avoid_: Attempt ceiling, attempt cap

**Trusted source**:
A network previously proven by a credential-backed sign-in for an account, recorded in `trusted_sources`. An existing account may use it to skip credential-specific bans and allowances (and later MFA step-up policy), never authentication itself. Session IP history is display and audit only; automatic refresh, failed attempts, and sign-out never record trust.
_Avoid_: Trusted IP, trusted context

**Archive**:
The app’s no-hard-delete guarantee: removed data leaves the live tables for an archive twin, so it disappears from the product while audit history survives. Derived counters (`auth_attempts`) and one-off capabilities whose permanent record lives elsewhere (`user_restore_grants`) have no archive twin and are swept instead.

**Email verification**:
Verify-before-create: a six-digit passcode authorizes User creation, so every User is verified by construction.

**Recovery anchor**:
The email address an account had before its first forward email change, held for the recovery window. A signed-out recovery code sent to that address restores it. One active anchor per User; a revert clears it instead of arming another.
_Avoid_: Backup email, recovery email

**Reactivation**:
The user-facing action that restores a removed account. User copy says reactivate, reactivation code, and reactivation link; code and data names say restore or grant (`restoreUser`, `user_restore_grants`, `RestoreGrantExpiredError`). The public route is `/reactivate-account/$grantId`. Distinct from the email-change recovery flow.

**Removal recovery**:
The grace period after account removal in which the owner can reactivate the account with a reactivation code. The current address always gets a restore grant; the recovery anchor gets one only when it was live at removal. The current-address grant runs for the absolute window from removal, while the recovery-anchor grant keeps the anchor’s original recovery-window deadline; removal never extends that deadline, and resending a code never extends either window.
_Avoid_: Undelete

**Restore grant**:
An expiring capability for one address a removal notice went to: the current address, or the recovery anchor that was live at removal. The current-address grant expires one restore window after removal; the recovery-anchor grant expires at the original recovery anchor’s deadline. Its random UUID is the public page handle, so the reactivation page never asks for or displays the email. A grant has no archive twin; once its window has been expired for the retention period it is hard-deleted, while the User archive and removal Activity remain the permanent record.
_Avoid_: Restore channel, recovery channel, restore link

**Restore code**:
The numeric code that authorizes a restore from one restore grant. It is Argon2-hashed, single-use, and rotated by resend. User copy calls it the reactivation code; code names say Restore. Distinct from the email-change recovery code.

**Static image**:
A committed raster image imported with `?responsive` and emitted as AVIF variants at build time. Shared images live in `src/assets/images/<domain>`; private ones live in `-images` beside their owner.
_Avoid_: Image asset

**Public asset**:
A file under `public/` served unchanged at a stable URL. `?responsive` has no effect on it. Keep content images out of it.
_Avoid_: Static asset
