import {Effect} from 'effect'

import {claimAndCaptureEvaluatedAt, isLiveAt} from '#/db/helpers/evaluated-at-fns.ts'
import {lockScopes} from '#/db/helpers/lock-scopes-fns.ts'
import type {Tx} from '#/db/helpers/types.ts'
import * as recoveriesCascades from '#/db/models/email-change-recoveries/cascades.ts'
import * as recoveriesQueries from '#/db/models/email-change-recoveries/queries.ts'

import {emailAnchorScope} from './_email-anchor-scope.ts'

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
 * The caller holds the User row lock (the auth-generation assertion), so the
 * anchor row is stable for this User. Claim every address the change could
 * touch before locking the anchor row, take one evaluation time after those
 * claims, and decide from the locked row’s raw timestamps: an anchor live at
 * `evaluatedAt` is kept or cleared, an expired one is archived and replaced for the
 * previous address. The daily retention sweep archives expired anchors past
 * `RECOVERY_ANCHOR_RETENTION_WINDOW` without that lock; if it removed the row
 * before the row lock, the absent row is treated as already cleaned up.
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
	/** Hint read only: the User row lock already held by the caller keeps it stable. */
	const [existing] = yield* recoveriesQueries.selectByUser({userId}, tx)

	const anchorAddresses = new Set([
		previousEmail.toLowerCase(),
		...(existing ? [existing.anchorEmail.toLowerCase()] : []),
	])

	const {
		claimed: [lockedExisting],
		evaluatedAt,
	} = yield* claimAndCaptureEvaluatedAt(
		tx,
		Effect.gen(function* () {
			yield* lockScopes([...anchorAddresses].map(emailAnchorScope), tx)

			return yield* recoveriesQueries.selectByUserForUpdate({userId}, tx)
		}),
	)

	if (lockedExisting && isLiveAt(lockedExisting.windowExpiresAt, evaluatedAt)) {
		if (lockedExisting.anchorEmail.toLowerCase() === newEmail.toLowerCase()) {
			yield* recoveriesCascades.archive({id: lockedExisting.id}, {tx})

			return {
				kind: 'cleared',
				anchorEmail: lockedExisting.anchorEmail,
			} satisfies EmailChangeAnchorResult
		}

		return {
			kind: 'kept',
			anchorEmail: lockedExisting.anchorEmail,
			windowExpiresAt: lockedExisting.windowExpiresAt,
		} satisfies EmailChangeAnchorResult
	}

	if (lockedExisting) yield* recoveriesCascades.archive({id: lockedExisting.id}, {tx})

	const [created] = yield* recoveriesQueries.insert(
		{userId, anchorEmail: previousEmail, codeHash, evaluatedAt},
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
