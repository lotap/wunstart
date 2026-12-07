import {Effect} from 'effect'

import type {Tx} from '#/db/helpers/types.ts'
import {archiveByEmail, archiveByUser} from '#/db/models/email-verifications/cascades.ts'

/**
 * Retires every outstanding `email_verifications` row tied to a user inside
 * the caller’s transaction, so a passcode minted before a credential change
 * cannot be redeemed after it.
 *
 * Two sweeps are required: user-keyed rows (reverify, email change) carry the
 * `userId`, while anon-keyed sign-in rows carry only the claimed email. The
 * email sweep therefore covers codes requested while signed out, and the user
 * sweep covers the rest.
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
	{userId, emails = []}: {userId: string; emails?: readonly string[]},
	{tx}: {tx: Tx},
) {
	yield* archiveByUser({userId}, {tx}).pipe(
		Effect.catchTag('ArchiveNotFoundError', () => Effect.void),
	)

	for (const email of new Set(emails))
		yield* archiveByEmail({email}, {tx}).pipe(
			Effect.catchTag('ArchiveNotFoundError', () => Effect.void),
		)
})
