import {Effect} from 'effect'

import {claimAndCaptureEvaluatedAt} from '#/db/helpers/evaluated-at-fns.ts'
import type {Tx} from '#/db/helpers/types.ts'
import * as emailVerificationsQueries from '#/db/models/email-verifications/queries.ts'
import {archiveTable} from '#/db/models/email-verifications/schemas.ts'
import {opsFailure} from '#/db/ops/ops-error.ts'

import {INVALID_PASSCODE_MESSAGE} from './_messages.ts'
import type {verify} from './_verify.ts'

/**
 * Burns a successfully verified passcode and moves the row to the archive table
 * inside the caller's transaction. The conditional delete re-checks the row's code
 * generation and expiry, so concurrent correct submissions cannot both burn the
 * same passcode and a new-code rotation cannot be burned by an in-flight verification
 * of the old code.
 */
export const burnPasscode = Effect.fn('emailVerifyBurnPasscode')(function* ({
	verification: {id, passcodeHash},
	email,
	tx,
	...identityIds
}: {
	verification: Effect.Success<ReturnType<typeof verify>>
	email: string
	tx: Tx
} & ({anonId: string} | {userId: string} | {anonId: string; userId: string})) {
	/** Lock the row before the guarded burn delete so its expiry check runs after any wait. */
	const {evaluatedAt} = yield* claimAndCaptureEvaluatedAt(
		tx,
		emailVerificationsQueries.lockForUpdate({id}, tx),
	)

	const [row] = yield* emailVerificationsQueries.deleteFromUnexpiredWithPasscodeAndEntityId(
		{id, passcodeHash, ...identityIds, evaluatedAt},
		tx,
	)

	if (!row)
		return yield* opsFailure({
			...identityIds,
			failedCredential: email,
			failureCause: 'NOT_FOUND_OR_EXPIRED',
			rateAllowance: 6,
			message: INVALID_PASSCODE_MESSAGE,
		})

	yield* tx.insert(archiveTable).values({...row, ...identityIds, verifiedAt: evaluatedAt})
})
