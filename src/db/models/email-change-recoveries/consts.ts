/** Email-change recovery window policy. */

/**
 * The absolute recovery window, measured from the first forward email change.
 * Because the window starts at the change, not the latest resend, no code
 * rotation can extend it. Postgres consumes this as an interval; the email copy
 * renders it as the recovery deadline.
 */
export const RECOVERY_WINDOW = '15 days'

/** Digits in a recovery code. */
export const RECOVERY_CODE_LENGTH = 8

/** The recovery code lifespan. A resend replaces the code and restarts this clock. */
export const RECOVERY_CODE_EXPIRATION = '2 hours'

/**
 * How long after a send before the same anchor may rotate and send again. The
 * auth attempt allowance bounds distinct requests; this floor serializes a
 * burst of resend clicks on one anchor.
 */
export const RECOVERY_RESEND_FLOOR = '1 minute'
