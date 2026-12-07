/**
 * The passcode expiry window applied when a row is minted or reset. The column
 * default and the reset path both derive from it. This passcode authenticates
 * sign-in and sign-up, so keep it within the ASVS out-of-band code ceiling
 */
export const PASSCODE_EXPIRATION = '10 minutes'
