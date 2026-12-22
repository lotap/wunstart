import {Effect} from 'effect'

import type {Tx} from '#/db/helpers/types.ts'
import * as recoveriesCascades from '#/db/models/email-change-recoveries/cascades.ts'
import * as recoveriesQueries from '#/db/models/email-change-recoveries/queries.ts'

/**
 * What the forward email change did to the User’s recovery anchor. The caller
 * chooses the post-commit message from it; the anchor itself never leaves this
 * transaction.
 */
type EmailChangeAnchorResult =
	| {kind: 'created'; anchorEmail: string; windowExpiresAt: Date}
	| {kind: 'kept'; anchorEmail: string; windowExpiresAt: Date}
	| {kind: 'cleared'; anchorEmail: string}

/**
 * Creates, keeps, or clears the single active recovery anchor in the change’s
 * transaction.
 *
 * The anchor is the address before the first forward change, so a later change
 * keeps it and never extends its window. Returning to the anchor clears it: the
 * account is already where recovery would put it. An expired anchor still owns
 * the one-per-User unique slot, so it is archived before a new one is armed.
 * There is no request-path lazy cleanup: an expired anchor stays until the next
 * forward change, removal, or the daily retention sweep archives it.
 *
 * The caller holds the User row lock (the auth-generation assertion), so a
 * concurrent forward change, revert, or removal for this User cannot archive
 * or replace the row between the select and the archive below; restore re-arm
 * runs against the removed User with no active anchor row and only inserts from
 * its archive. The daily retention sweep archives expired anchors past
 * `RECOVERY_ANCHOR_RETENTION_WINDOW` without that lock, so an expired row may
 * already be gone; that absent archive is treated as already cleaned up. A
 * count mismatch from a concurrent delete race still surfaces, rolling the
 * caller’s transaction back for its `retryTransientOrArchiveRace`. If that
 * retry runs after the anchor window has closed, it arms a fresh anchor for
 * the previous address instead of clearing — accepted: the return-to-anchor
 * clear applies only while the window is active, so after expiry the change is
 * an ordinary forward change.
 */
export const applyEmailChangeAnchor = Effect.fn('applyEmailChangeAnchor')(function* ({
	userId,
	previousEmail,
	newEmail,
	codeHash,
	tx,
}: {
	userId: string
	previousEmail: string
	newEmail: string
	codeHash: string
	tx: Tx
}) {
	const [existing] = yield* recoveriesQueries.selectByUser({userId}, tx)

	const affectedAnchorEmail = existing?.isWindowActive ? existing.anchorEmail : previousEmail

	yield* recoveriesQueries.lockAnchorEmail({anchorEmail: affectedAnchorEmail}, tx)

	if (existing?.isWindowActive) {
		if (existing.anchorEmail.toLowerCase() === newEmail.toLowerCase()) {
			yield* recoveriesCascades.archive({id: existing.id}, {tx})

			return {kind: 'cleared', anchorEmail: existing.anchorEmail} satisfies EmailChangeAnchorResult
		}

		return {
			kind: 'kept',
			anchorEmail: existing.anchorEmail,
			windowExpiresAt: existing.windowExpiresAt,
		} satisfies EmailChangeAnchorResult
	}

	if (existing)
		yield* recoveriesCascades.archive({id: existing.id}, {tx}).pipe(
			/** The retention sweep can remove an expired anchor without the User lock */
			Effect.catchTag('ArchiveNotFoundError', () => Effect.void),
		)

	const [created] = yield* recoveriesQueries.insert(
		{userId, anchorEmail: previousEmail, codeHash},
		tx,
	)

	if (!created)
		return yield* Effect.die(new Error('Problem creating the email change recovery anchor'))

	return {
		kind: 'created',
		anchorEmail: created.anchorEmail,
		windowExpiresAt: created.windowExpiresAt,
	} satisfies EmailChangeAnchorResult
})
