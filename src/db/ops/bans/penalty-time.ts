import {EXCESSIVE_ACTIVITIES_THRESHOLD} from '#/db/models/activities/consts.ts'
import {
	PENALTY_EXPONENT_GUARD,
	PENALTY_INTERVAL_INITIAL_SECONDS,
	PENALTY_INTERVAL_MAX_SECONDS,
} from '#/db/models/bans/consts.ts'

/**
 * Exponential penalty duration in seconds from non-negative total activity
 * weight, capped at the max. Non-negative weights are enforced at the write
 * boundaries (activity weight, ops-error weight, ban totalWeight, and ban
 * extension delta).
 */
export function calculatePenaltySeconds(totalWeight: bigint | null) {
	if (totalWeight === null) return PENALTY_INTERVAL_INITIAL_SECONDS

	if (totalWeight > Number.MAX_SAFE_INTEGER || totalWeight < Number.MIN_SAFE_INTEGER)
		return PENALTY_INTERVAL_MAX_SECONDS

	const quantity = Math.ceil(
		Math.pow(
			2,
			Math.min(Number(totalWeight) / EXCESSIVE_ACTIVITIES_THRESHOLD - 1, PENALTY_EXPONENT_GUARD),
		),
	)

	return Math.min(quantity * PENALTY_INTERVAL_INITIAL_SECONDS, PENALTY_INTERVAL_MAX_SECONDS)
}
