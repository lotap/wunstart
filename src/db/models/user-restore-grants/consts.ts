/**
 * Restore-grant policy.
 *
 * A grant's window is absolute from removal; resending a code never extends it.
 * The code lifespan is shorter than the window, so a code can expire and be
 * rotated while the grant is still redeemable.
 */

/** The absolute restore window, measured from removal. Postgres consumes it as an interval; the notice renders the stored deadline. */
export const RESTORE_WINDOW = '15 days'

/** The restore code lifespan. A resend replaces the code and restarts this clock. */
export const RESTORE_CODE_EXPIRATION = '2 hours'

/**
 * How long after a send before the grant may rotate and send again. The auth
 * attempt allowance bounds distinct requests; this floor serializes a burst of
 * resend clicks on one grant.
 */
export const RESTORE_RESEND_FLOOR = '1 minute'

/** Digits in a restore code; the notice carries it as a zero-padded string. */
export const RESTORE_CODE_LENGTH = 8
