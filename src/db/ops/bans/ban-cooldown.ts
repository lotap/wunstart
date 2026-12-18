import {DateTime} from 'effect'

import type {BanScope} from '#/db/models/activities---bans/validations.ts'
import {PENALTY_INTERVAL_INITIAL_SECONDS} from '#/db/models/bans/consts.ts'
import {allowRatePerWindow} from '#/db/ops/ops-error.ts'

import {BAN_COOLDOWN_GENERIC_MESSAGE} from './messages.ts'
import {calculatePenaltySeconds} from './penalty-time.ts'

/** `rateLimitFailure` spends `rateAllowance: 1`, i.e. the full threshold */
const RATE_LIMIT_DENIAL_WEIGHT = BigInt(allowRatePerWindow(1))

/** Rounds a cooldown up to whole minutes; a sub-minute cooldown reads as one minute. */
const formatCooldownMinutes = (seconds: number) => {
	const minutes = Math.max(1, Math.ceil(seconds / 60))

	return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`
}

type BanCooldownRow = {
	scope: BanScope
	source: 'active_bans' | 'excessive_activities'
	expiresAt: Date | null
	totalWeight: bigint
}

/**
 * Predicts the ban cooldown after this denial is applied. Credential scopes
 * are excluded because their expiry would reveal another address's ban state.
 * Shared by auth pre-checks and app-facing product-action assertions.
 */
export const formatBanCooldownMessage = (rows: readonly BanCooldownRow[]) => {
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
		return BAN_COOLDOWN_GENERIC_MESSAGE

	const nowMilliseconds = DateTime.nowUnsafe().epochMilliseconds

	let seconds = 0

	for (const row of displayableActiveBans) {
		if (row.expiresAt === null) continue

		const remaining = Math.max(1, Math.ceil((row.expiresAt.getTime() - nowMilliseconds) / 1000))

		/** `extendMany` derives the active ban's new expiry from its post-incoming total */
		const extension = calculatePenaltySeconds(row.totalWeight + RATE_LIMIT_DENIAL_WEIGHT)

		seconds = Math.max(seconds, remaining, extension)
	}

	for (const row of displayableNewBans) {
		/** A new ban is seeded from the excessive window total before this denial */
		const penalty = calculatePenaltySeconds(row.totalWeight)

		seconds = Math.max(seconds, penalty)
	}

	if (seconds === 0) seconds = PENALTY_INTERVAL_INITIAL_SECONDS

	return `Too many attempts. Try again in ${formatCooldownMinutes(seconds)}.`
}
