import {DateTime} from 'effect'

import {PENALTY_INTERVAL_INITIAL_QTY} from '#/db/models/bans/consts.ts'
import {BAN_RETRY_GENERIC_MESSAGE} from '#/db/ops/auth/messages.ts'

import type {CurrentBansAndExcessiveActivitiesRows} from '../_current-bans-and-excessive-activities.ts'

/** Rounds a wait up to whole minutes; a sub-minute wait reads as one minute. */
const formatWait = (seconds: number) => {
	const minutes = Math.max(1, Math.ceil(seconds / 60))

	return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`
}

/**
 * Formats the wait a ban refusal advertises. The latest displayable ban expiry
 * is the wait; a refusal with no active ban is about to create the initial
 * one-minute ban, so that is the fallback. The result is client-safe: it names
 * no email, link, or scope.
 *
 * A credential ban is excluded: its key is the claimed address, so displaying
 * its expiry would let one caller read another address's ban state. When it is
 * the only active ban, the refusal returns the generic message instead.
 */
export const formatBanRetryWait = (rows: CurrentBansAndExcessiveActivitiesRows) => {
	const activeBans = rows.filter((row) => row.source === 'active_bans' && row.expiresAt !== null)

	const displayableBans = activeBans.filter((row) => row.scope !== 'FAILED_CREDENTIAL')

	if (activeBans.length > 0 && displayableBans.length === 0) return BAN_RETRY_GENERIC_MESSAGE

	const latestExpiry = displayableBans.reduce<Date | null>((latest, row) => {
		if (row.expiresAt === null) return latest

		return latest === null || row.expiresAt > latest ? row.expiresAt : latest
	}, null)

	const seconds =
		latestExpiry === null
			? PENALTY_INTERVAL_INITIAL_QTY * 60
			: Math.max(
					1,
					Math.ceil((latestExpiry.getTime() - DateTime.nowUnsafe().epochMilliseconds) / 1000),
				)

	return `Too many attempts. Try again in ${formatWait(seconds)}.`
}
