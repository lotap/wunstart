import {EXCESSIVE_ACTIVITIES_THRESHOLD} from '#/db/models/activities/consts.ts'
import {
	PENALTY_EXPONENT_GUARD,
	PENALTY_INTERVAL_INITIAL,
	PENALTY_INTERVAL_INITIAL_QTY,
	PENALTY_INTERVAL_MAX_QTY,
	PENALTY_INTERVAL_UNIT,
} from '#/db/models/bans/consts.ts'

/**
 * Exponentially increase the penalty time based on the total weight of activities
 *
 * This also means that if a "heavy" activity tips the total weight over the threshold,
 * then the calculated penalty will reflect that.
 * Eg with the current threshold and a 1-minute initial interval:
 * - 1× threshold → 1 minute
 * - 2× → 2 minutes
 * - 3× → 4 minutes
 * - 4× → 8 minutes
 * - 5× → 16 minutes
 * - 6× → 32 minutes
 * - 7× → 64 minutes
 * - 8× → 120 minutes (the cap)
 * - 9×+ → 120 minutes
 */
export function calculatePenaltyTime(totalWeight: bigint | null) {
	if (totalWeight === null) return PENALTY_INTERVAL_INITIAL

	if (totalWeight > Number.MAX_SAFE_INTEGER || totalWeight < Number.MIN_SAFE_INTEGER)
		return `${PENALTY_INTERVAL_MAX_QTY} ${PENALTY_INTERVAL_UNIT}`

	/**
	 * 2^0 = 1, so the calculated time equals the initial penalty time exactly at the threshold.
	 *
	 * The inner Math.min guards the exponent at {@link PENALTY_EXPONENT_GUARD},
	 * the smallest exponent where the duration cap is already reached; the outer
	 * min applies the 120-minute duration cap last.
	 */
	const quantity = Math.min(
		Math.ceil(
			PENALTY_INTERVAL_INITIAL_QTY *
				Math.pow(
					2,
					Math.min(
						Number(totalWeight) / EXCESSIVE_ACTIVITIES_THRESHOLD - 1,
						PENALTY_EXPONENT_GUARD,
					),
				),
		),
		PENALTY_INTERVAL_MAX_QTY,
	)

	return `${quantity} ${quantity === 1 ? 'minute' : PENALTY_INTERVAL_UNIT}`
}
