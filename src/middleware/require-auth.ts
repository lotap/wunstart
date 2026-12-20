import {createMiddleware} from '@tanstack/react-start'

import {SIGN_IN_REQUIRED_MESSAGE} from '#/isomorphic/auth-messages.ts'
import type {GlobalServerFnContext} from '#/start-types.ts'

import {throwKnownServerError} from './known-server-error.ts'

export const requireAuth = createMiddleware({type: 'function'}).server(async ({next, context}) => {
	const ctx: unknown = context
	// SAFETY: standalone `function` middlewares can't declare their context type,
	// only chained `.middleware([...])` can. The global chain provides the verified
	// context; the verification middlewares throw 503 on an outage before this guard
	// runs. The framework types the standalone context as `undefined`, so it is
	// widened to `unknown` before the single assertion.
	const {auth} = ctx as GlobalServerFnContext

	/**
	 * `requireAuth` reads the already-verified identity from `verifyAuth`; it
	 * does not end cookies. `verifyAuth` supplies `null` when no usable
	 * credentials remain (including a cookie pair it cleared on a definitively
	 * invalid token). Ban or attempt-allowance refusals and infrastructure
	 * failures throw from the op/verification boundary as 429 or 503 instead of
	 * reaching this guard. This 401 is therefore display copy for a missing
	 * identity, not the `SESSION_EXPIRED_MESSAGE` dead-session signal.
	 */
	if (!auth) throwKnownServerError(401, SIGN_IN_REQUIRED_MESSAGE)

	return next({context: {auth}})
})
