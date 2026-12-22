/**
 * How long a session stays valid, from creation and again from each rotation.
 * The column default and the refresh op both derive from it
 */
export const SESSION_EXPIRATION_DAYS = 30

/** Lifetime of the successor nonce minted by a refresh rotation. */
export const REFRESH_GRACE_SECONDS = 30

/**
 * Absolute lifetime cap measured from session creation. The cap is derived from
 * `createdAt`, never stored, so tightening or removing it applies to existing
 * sessions on the next request. `null` disables the cap entirely.
 */
export const SESSION_ABSOLUTE_EXPIRATION_DAYS: number | null = 90
