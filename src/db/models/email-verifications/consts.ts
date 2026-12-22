/**
 * The passcode expiry window applied when a row is minted or rotated. The column
 * default and the rotation path both derive from it. This passcode authenticates
 * sign-in and sign-up, so keep it within the ASVS out-of-band code ceiling
 */
export const PASSCODE_EXPIRATION = '10 minutes'

/**
 * How long an expired verification row stays in the active table before the
 * daily archive sweep moves it to the archive twin.
 */
export const EMAIL_VERIFICATION_RETENTION_WINDOW = '1 day'
