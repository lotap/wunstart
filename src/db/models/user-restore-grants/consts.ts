/** Absolute CURRENT restore window from removal; resends never extend it. ANCHOR instead keeps the recovery anchor deadline. */
export const RESTORE_WINDOW = '15 days'

/** Code lifespan; a resend restarts this clock. */
export const RESTORE_CODE_EXPIRATION = '2 hours'

/** Minimum time between resends for one grant. */
export const RESTORE_RESEND_FLOOR = '1 minute'

/** Digits in a restore code. */
export const RESTORE_CODE_LENGTH = 8

/** How long a closed grant is kept past its window before the daily purge. */
export const RESTORE_GRANT_RETENTION_WINDOW = '30 days'
