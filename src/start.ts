import {createStart, createCsrfMiddleware} from '@tanstack/react-start'

import {createRateLimit} from './middleware/rate-limit.ts'
import {sanitizeErrors, sanitizeServerFnErrors} from './middleware/sanitize-errors.ts'
import {securityHeaders} from './middleware/security-headers.ts'
import {markServerFnErrors, serverFnFetch} from './middleware/server-fn-client.ts'
import {serverFnNoStore} from './middleware/server-fn-no-store.ts'
import {verifyAnon} from './middleware/verify-anon.ts'

const csrfMiddleware = createCsrfMiddleware({
	filter: (ctx) => ctx.handlerType === 'serverFn',
})

export const startInstance = createStart(() => ({
	requestMiddleware: [securityHeaders, csrfMiddleware, sanitizeErrors],
	functionMiddleware: [
		markServerFnErrors,
		sanitizeServerFnErrors,
		serverFnNoStore,
		createRateLimit(150),
		verifyAnon,
	],
	serverFns: {fetch: serverFnFetch},
}))
