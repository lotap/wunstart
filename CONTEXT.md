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
A person with an account: the identity behind sign-in and the subject of bans. Code and models say User; product copy may say “account”.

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

**Ban**:
A temporary block on one scope — IP, credential (the email the attempt claimed), User, or Anon — once weighted Activity crosses the threshold within a window.

**Auth attempt allowance**:
The fixed number of unauthenticated credential presentations one target — a client network or a claimed email — may make per window. It bounds the hashing work an attacker can force; it is not a Ban, which failure Weight still decides. The network allowance is the durable backstop. When the allowance is exhausted, the request is denied before any hash.
_Avoid_: Attempt ceiling, attempt cap

**Archive**:
The app’s no-hard-delete guarantee: removed data leaves the live tables for an archive twin, so it disappears from the product while audit history survives. Derived counters and expiring capabilities record no lasting fact, so they have no archive twin and are swept instead.

**Email verification**:
Verify-before-create: a six-digit passcode authorizes User creation, so every User is verified by construction.

**Recovery anchor**:
The email address an account had before its first forward email change, held for a 15-day recovery window. A signed-out 8-digit code sent to that address restores it. One active anchor per User; a revert clears it instead of arming another.
_Avoid_: Backup email, recovery email

**Reactivation**:
The user-facing action that restores a removed account. User copy says reactivate, reactivation code, and reactivation link; code and data names say restore (`restoreUser`, `user_restore_grants`, `RestoreGrant`). The public route is `/reactivate-account/$grantId`. Distinct from the email-change recovery flow.

**Removal recovery**:
The 15-day grace period after account removal in which the owner can reactivate the account with a reactivation code. The current address always gets a restore grant; the recovery anchor gets one only when it was live at removal. The window is absolute from removal, and resending a code never extends it.
_Avoid_: Undelete

**Restore grant**:
An expiring capability for one address a removal notice went to: the current address, or the recovery anchor that was live at removal. Its random UUID is the public page handle, so the reactivation page never asks for or displays the email. A grant has no archive twin; once its window has been expired for the retention period it is hard-deleted, while the User archive and removal Activity remain the permanent record.
_Avoid_: Restore channel, recovery channel, restore link

**Restore code**:
The eight-digit, two-hour code that authorizes a restore from one restore grant. It is Argon2-hashed, single-use, and rotated by resend. User copy calls it the reactivation code; code names say Restore. Distinct from the email-change recovery code.

**Static image**:
A committed raster image imported with `?responsive` and emitted as AVIF variants at build time. Shared images live in `src/assets/images/<domain>`; private ones live in `-images` beside their owner.
_Avoid_: Image asset

**Public asset**:
A file under `public/` served unchanged at a stable URL. `?responsive` has no effect on it. Keep content images out of it.
_Avoid_: Static asset
