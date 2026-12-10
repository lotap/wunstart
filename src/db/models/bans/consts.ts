/** First ban length. A refusal during the ban doubles it, up to the cap. */
export const PENALTY_INTERVAL_INITIAL_QTY = 1

export const PENALTY_INTERVAL_MAX_QTY = 120

export const PENALTY_INTERVAL_UNIT = 'minutes'

/** Valid SQL and readable as a column default; calculated strings use the numeric QTY/unit. */
export const PENALTY_INTERVAL_INITIAL = '1 minute'

/**
 * Overflow guard, not a duration policy: {@link PENALTY_INTERVAL_MAX_QTY} is
 * the only duration cap. This is the smallest exponent where that cap is
 * already reached (2^7 = 128 > 120); keeping the exponent here also keeps
 * PostgreSQL `power` finite. The duration cap is applied before the single
 * `::int` cast, so the cast does not depend on this guard.
 */
export const PENALTY_EXPONENT_GUARD = Math.ceil(
	Math.log2(PENALTY_INTERVAL_MAX_QTY / PENALTY_INTERVAL_INITIAL_QTY),
)
