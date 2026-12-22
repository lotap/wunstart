/**
 * The fixed window each row covers: anchored at the first presentation that
 * opens it, then reset lazily on the first upsert after it expires, so one
 * sliding span can see up to two allowances across a boundary. Nothing resets on
 * a successful presentation.
 */
export const AUTH_ATTEMPT_WINDOW = '10 minutes'

/**
 * Presentations allowed per target per window. `credential` follows the email a
 * presentation claimed; `network` follows the client network; `account` follows
 * the signed-in user for authenticated credential operations (reverify,
 * email-change passcode verification, signed-in passcode sends). Every
 * presentation counts, success included. The bound is hashing/send work rather
 * than failed guesses. The network allowance is the durable backstop: it keeps
 * counting across isolates. These are throughput bounds, not a lockout — the
 * failure-weighted bans still decide who is locked out and for how long.
 */
export const AUTH_ATTEMPT_ALLOWANCE = {credential: 12, network: 60, account: 12} as const

/**
 * How long an auth attempt row is retained from `windowStart` (when its window
 * opened), matching `deleteByCutoff` in `queries.ts`. Long enough to read a
 * just-closed window while investigating; one row per key, so the sweep only has
 * to stop the key set growing, not trim rows within a key
 */
export const AUTH_ATTEMPT_RETENTION_WINDOW = '1 day'
