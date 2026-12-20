/** Anon identity policy constants. */

/**
 * Anon identity lifetime. The JWS expiry and the cookie expiry both derive from
 * it, so the server and the browser stop accepting the identity together.
 */
export const ANON_COOKIE_WEEKS = 8

/**
 * How stale a verified Anon token may be before it is re-signed. The identity
 * slides forward on active visits, but re-signing on every server function
 * would resend a token that can approach the cookie budget, so renewal is
 * throttled to one interval.
 */
export const ANON_TOKEN_RENEWAL_MILLISECONDS = 24 * 60 * 60 * 1000
