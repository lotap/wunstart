import {Effect} from 'effect'

import {ArchiveCountMismatchError} from '#/db/helpers/archive-fns.ts'
import type {Tx} from '#/db/helpers/types.ts'
import {archiveByEmail, archiveByUser} from '#/db/models/email-verifications/cascades.ts'
import {
	extractPgCode,
	extractPgConstraintCause,
	extractPgErrorMessage,
} from '#/db/ops/_extract-pg-error.ts'

/**
 * Bounded savepoint attempts for one email sweep: each `23503` means a dead
 * Anon’s rows were removed by its cascade, so retries drain; exhausting the cap
 * converts the surviving FK failure to `ArchiveCountMismatchError` so the
 * caller rolls back and retries instead of committing a partial sweep.
 */
const EMAIL_PASSCODE_SWEEP_ATTEMPTS = 3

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
 * after commit would leave a window where the new password, email, or auth
 * generation is live while the old code still redeems. Sharing the transaction
 * means both states become visible together.
 *
 * The archive keeps the row but not `passcodeHash`: the hash is credential
 * material, and nothing verifies a dead code again, so a copy would only widen
 * its exposure.
 *
 * Each email sweep runs in a savepoint and retries in a bounded loop when its
 * archive insert hits Postgres `23503`: a concurrent Anon retirement deleted a
 * parent row after the select. One failed batch proves at least one dead
 * parent’s rows were removed by its cascade, so fresh savepoint retries drain;
 * if the cap is reached, the surviving `23503` becomes an
 * `ArchiveCountMismatchError` so the caller’s `retryTransientOrArchiveRace`
 * rolls back and retries the transaction instead of surfacing a constraint
 * 500. Other database failures are not retried.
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
		for (let attempt = 1; attempt <= EMAIL_PASSCODE_SWEEP_ATTEMPTS; attempt++) {
			const swept = yield* tx
				.transaction((savepointTx) => archiveByEmail({email}, {tx: savepointTx}))
				.pipe(
					Effect.as(true),
					Effect.catchTags({
						ArchiveNotFoundError: () => Effect.succeed(true),
						EffectDrizzleQueryError: (drizzleError) => {
							if (extractPgCode(drizzleError) !== '23503') return Effect.fail(drizzleError)

							if (attempt === EMAIL_PASSCODE_SWEEP_ATTEMPTS) {
								const constraint = extractPgConstraintCause(drizzleError)

								const detail = [
									extractPgErrorMessage(drizzleError),
									constraint ? `constraint ${constraint}` : undefined,
								]
									.filter((part): part is string => part !== undefined && part !== '')
									.join('; ')

								return Effect.fail(
									new ArchiveCountMismatchError({
										message: `EMAIL PASSCODE SWEEP: 23503 persisted after ${EMAIL_PASSCODE_SWEEP_ATTEMPTS} savepoint attempts${detail ? ` (${detail})` : ''}`,
										cause: drizzleError,
									}),
								)
							}

							return Effect.succeed(false)
						},
					}),
				)

			if (swept) break
		}
})
