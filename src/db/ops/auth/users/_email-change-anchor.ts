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
 * Taking the address advisory lock or the anchor row lock can wait, so the
 * active/expired decision comes from a fresh post-lock re-read of active flags
 * after both locks. If the anchor expired during either wait, the change
 * archives it and arms a new anchor for the previous address, taking that
 * address’s lock too when it differs from the initially locked one.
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
 * an ordinary forward change. The clear’s `archiveLive` delete rechecks the
 * window at statement execution, so an expiry crossed before the delete raises
 * that archive mismatch and takes the same expired-branch retry.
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

	const initialAffectedAnchorEmail = existing?.isWindowActive ? existing.anchorEmail : previousEmail

	yield* recoveriesQueries.lockAnchorEmail({anchorEmail: initialAffectedAnchorEmail}, tx)

	/**
	 * Taking the address advisory lock and the anchor row lock can wait, so
	 * lock the active anchor row first, then choose clear/keep/create from a
	 * fresh post-lock read of active flags. An anchor that expired while either
	 * wait was held is archived as expired and the change arms a new anchor for
	 * `previousEmail`.
	 */
	yield* recoveriesQueries.selectByUserForUpdate({userId}, tx)

	const [lockedExisting] = yield* recoveriesQueries.selectByUser({userId}, tx)

	const affectedAnchorEmail = lockedExisting?.isWindowActive
		? lockedExisting.anchorEmail
		: previousEmail

	let freshExisting = lockedExisting

	if (affectedAnchorEmail.toLowerCase() !== initialAffectedAnchorEmail.toLowerCase()) {
		yield* recoveriesQueries.lockAnchorEmail({anchorEmail: affectedAnchorEmail}, tx)

		/** The second address lock can wait; re-read flags after it before deciding. */
		const [refreshedExisting] = yield* recoveriesQueries.selectByUser({userId}, tx)
		freshExisting = refreshedExisting
	}

	if (freshExisting?.isWindowActive) {
		if (freshExisting.anchorEmail.toLowerCase() === newEmail.toLowerCase()) {
			yield* recoveriesCascades.archiveLive({id: freshExisting.id}, {tx})

			return {
				kind: 'cleared',
				anchorEmail: freshExisting.anchorEmail,
			} satisfies EmailChangeAnchorResult
		}

		/** Final keep guard: if the window closed after the read, fall through as expired. */
		const [liveAnchor] = yield* recoveriesQueries.selectLiveByUser({userId}, tx)

		if (liveAnchor)
			return {
				kind: 'kept',
				anchorEmail: liveAnchor.anchorEmail,
				windowExpiresAt: liveAnchor.windowExpiresAt,
			} satisfies EmailChangeAnchorResult
	}

	if (freshExisting)
		yield* recoveriesCascades.archive({id: freshExisting.id}, {tx}).pipe(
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
