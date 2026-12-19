import {createServerFn} from '@tanstack/react-start'

import {requireAnonRegistered} from '#/middleware/require-anon-registered.ts'
import {requireAnon} from '#/middleware/require-anon.ts'
import {requireAuth} from '#/middleware/require-auth.ts'

/**
 * Shared server-fn builders. Keep each a top-level `createServerFn()` call:
 * the TanStack Start compiler resolves builder values and direct calls
 * statically, so wrapping one in a helper function breaks compilation. This is
 * the only app module that imports `createServerFn`; pick the builder matching
 * the op's guard.
 */

/** Signed-in User only. */
export const createAuthenticatedServerFn = createServerFn().middleware([requireAuth])

/** Anon only. */
export const createAnonServerFn = createServerFn().middleware([requireAnon])

/** Anon with a registered identity (passcode flows). */
export const createAnonRegisteredServerFn = createServerFn().middleware([requireAnonRegistered])

/** Explicitly guardless; only for the session probe `handleVerifyAuth`. */
export const createPublicServerFn = createServerFn()
