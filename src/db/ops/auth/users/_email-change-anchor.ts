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
 *
 * The caller holds the User row lock (the identity-generation assertion), so a
 * concurrent forward change or revert for this User cannot interleave. A
 * lazy expiry archive from the public recovery page does not take that lock
 * and can remove the selected row once its window closes, in either archive
 * branch below. That lost race is `ArchiveNotFoundError` (the row is already
 * gone) and is swallowed here; a count mismatch from the archive’s own delete
 * race surfaces instead, rolling the caller’s transaction back for its
 * `retryTransientOrArchiveRace`. If that retry runs after the anchor window has
 * closed, it arms a fresh anchor for the previous address instead of clearing —
 * accepted: the return-to-anchor clear applies only while the window is active,
 * so after expiry the change is an ordinary forward change.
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

	if (existing?.isWindowActive) {
		if (existing.anchorEmail.toLowerCase() === newEmail.toLowerCase()) {
			yield* recoveriesCascades.archive({id: existing.id}, {tx}).pipe(
				/** A concurrent lazy archive already removed the row once its window closed */
				Effect.catchTag('ArchiveNotFoundError', () => Effect.void),
			)

			return {kind: 'cleared', anchorEmail: existing.anchorEmail} satisfies EmailChangeAnchorResult
		}

		return {
			kind: 'kept',
			anchorEmail: existing.anchorEmail,
			windowExpiresAt: existing.windowExpiresAt,
		} satisfies EmailChangeAnchorResult
	}

	if (existing) {
		yield* recoveriesCascades.archive({id: existing.id}, {tx}).pipe(
			/** A concurrent lazy archive of the expired row already did this */
			Effect.catchTag('ArchiveNotFoundError', () => Effect.void),
		)
	}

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
