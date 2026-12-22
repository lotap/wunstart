/**
 * User-facing copy emitted by middleware at the HTTP boundary.
 *
 * Middleware-owned display messages live here; copy shared with db ops lives in
 * `#/db/ops/messages.ts`. Internal/log text stays with the middleware that owns
 * it; client-imported contract strings live in `#/isomorphic`.
 */

/** The request exceeded an in-memory rate-limit window. */
export const RATE_LIMITED_MESSAGE = 'Slow down a bit, then try again.'
