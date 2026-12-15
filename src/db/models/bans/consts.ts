/** First ban length in seconds. */
export const PENALTY_INTERVAL_INITIAL_SECONDS = 60

/** Maximum ban length in seconds. */
export const PENALTY_INTERVAL_MAX_SECONDS = 120 * 60

/** Default SQL interval for a new ban. */
export const PENALTY_INTERVAL_INITIAL = `${PENALTY_INTERVAL_INITIAL_SECONDS} seconds`

/** Smallest exponent that reaches the duration cap; also bounds PostgreSQL `power`. */
export const PENALTY_EXPONENT_GUARD = Math.ceil(
	Math.log2(PENALTY_INTERVAL_MAX_SECONDS / PENALTY_INTERVAL_INITIAL_SECONDS),
)
