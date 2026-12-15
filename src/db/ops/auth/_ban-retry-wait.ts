import {DateTime} from 'effect'

import {PENALTY_INTERVAL_INITIAL_SECONDS} from '#/db/models/bans/consts.ts'
import {BAN_RETRY_GENERIC_MESSAGE} from '#/db/ops/auth/messages.ts'
import {allowRatePerWindow} from '#/db/ops/ops-error.ts'

import type {CurrentBansAndExcessiveActivitiesRows} from '../_current-bans-and-excessive-activities.ts'
import {calculatePenaltySeconds} from './_calc-penalty-time.ts'

/** `rateLimitFailure` spends `rateAllowance: 1`, i.e. the full threshold */
const RATE_LIMIT_DENIAL_WEIGHT = BigInt(allowRatePerWindow(1))

/** Rounds a wait up to whole minutes; a sub-minute wait reads as one minute. */
const formatWait = (seconds: number) => {
	const minutes = Math.max(1, Math.ceil(seconds / 60))

	return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`
}

/**
 * Predicts the wait after this refusal is applied. Credential scopes are
 * excluded because their expiry would reveal another address's ban state.
 */
export const formatBanRetryWait = (rows: CurrentBansAndExcessiveActivitiesRows) => {
	const activeBans = rows.filter((row) => row.source === 'active_bans' && row.expiresAt !== null)

	const excessiveActivities = rows.filter((row) => row.source === 'excessive_activities')

	const displayableActiveBans = activeBans.filter((row) => row.scope !== 'FAILED_CREDENTIAL')

	const existingScopes = new Set(activeBans.map((row) => row.scope))

	const displayableNewBans = excessiveActivities.filter(
		(row) => row.scope !== 'FAILED_CREDENTIAL' && !existingScopes.has(row.scope),
	)

	if (
		activeBans.length + excessiveActivities.length > 0 &&
		displayableActiveBans.length === 0 &&
		displayableNewBans.length === 0
	)
		return BAN_RETRY_GENERIC_MESSAGE

	const nowMilliseconds = DateTime.nowUnsafe().epochMilliseconds

	let seconds = 0

	for (const row of displayableActiveBans) {
		if (row.expiresAt === null) continue

		const remaining = Math.max(1, Math.ceil((row.expiresAt.getTime() - nowMilliseconds) / 1000))

		/** `extendMany` derives the active ban's new expiry from its post-incoming total */
		const extension = calculatePenaltySeconds(
			// oxlint-disable-next-line typescript/no-unnecessary-type-conversion -- Postgres bigint arrives as a string
			BigInt(row.totalWeight) + RATE_LIMIT_DENIAL_WEIGHT,
		)

		seconds = Math.max(seconds, remaining, extension)
	}

	for (const row of displayableNewBans) {
		/** A new ban is seeded from the excessive window total before this refusal */
		const penalty = calculatePenaltySeconds(
			// oxlint-disable-next-line typescript/no-unnecessary-type-conversion -- Postgres bigint arrives as a string
			BigInt(row.totalWeight),
		)

		seconds = Math.max(seconds, penalty)
	}

	if (seconds === 0) seconds = PENALTY_INTERVAL_INITIAL_SECONDS

	return `Too many attempts. Try again in ${formatWait(seconds)}.`
}
