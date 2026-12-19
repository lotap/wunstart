import {Effect} from 'effect'

import type {Tx} from '#/db/helpers/types.ts'
import {archiveByEmail, archiveByUser} from '#/db/models/email-verifications/cascades.ts'

/**
 * Retires outstanding `email_verifications` rows inside the caller’s
 * transaction: user-keyed rows when `userId` is supplied, plus rows matching
 * each address in `emails` (`archiveByEmail` matches `lower(email)` across
 * owners, covering anon-keyed sign-in/sign-up rows and any remaining
 * address-keyed rows). Credential-change and sign-out-all ops pass both
 * sweeps; `removeUser` passes only the removed current address because the
 * users cascade already archived the user-keyed rows with `usersArchiveId`
 * and the live anchor address may belong to another account.
 *
 * The sweep shares the credential-change transaction on purpose: retiring
 * after commit would leave a window where the new password, email, or session
 * generation is live while the old code still redeems. Sharing the
 * transaction means both states become visible together.
 *
 * The archive keeps the row but not `passcodeHash`: the hash is credential
 * material, and nothing verifies a dead code again, so a copy would only widen
 * its exposure.
 *
 * `ArchiveNotFoundError` means another writer already retired the rows — the
 * normal no-op for either sweep. `ArchiveCountMismatchError` stays uncaught so
 * the caller’s `retryTransientOrArchiveRace` rolls the transaction back and
 * retries.
 */
export const retireUserPasscodes = Effect.fn('retireUserPasscodes')(function* (
	{userId, emails = []}: {userId?: string; emails?: readonly string[]},
	{tx}: {tx: Tx},
) {
	if (userId)
		yield* archiveByUser({userId}, {tx}).pipe(
			Effect.catchTag('ArchiveNotFoundError', () => Effect.void),
		)

	for (const email of new Set(emails))
		yield* archiveByEmail({email}, {tx}).pipe(
			Effect.catchTag('ArchiveNotFoundError', () => Effect.void),
		)
})
