import {isNotFound} from '@tanstack/react-router'
import {
	createMiddleware,
	X_TSS_RAW_RESPONSE,
	X_TSS_SERIALIZED,
	type CustomFetch,
} from '@tanstack/react-start'
import {Schema} from 'effect'

import {UNEXPECTED_ERROR_MESSAGE} from '#/isomorphic/messages.ts'
import {UserFacingServerErrorSchema} from '#/isomorphic/server-fn-error.ts'
import {UserFacingError} from '#/lib/user-facing-error.ts'

/**
 * Server-function redirects and not-found errors are the two untagged JSON
 * bodies in Start's server-fn protocol; normal results and errors carry the
 * serialized header.
 */
const UntaggedServerFnFallback = Schema.Union([
	Schema.Struct({isNotFound: Schema.Literal(true)}),
	Schema.Struct({isSerializedRedirect: Schema.Literal(true)}),
])

/**
 * A response from Start carries either its serialized-result header or a raw
 * response marker. Any other untagged response came from an intermediary — an
 * edge error page, proxy, or platform failure — and must not reach the
 * server-function parser.
 */
async function isStartServerFnResponse(response: Response) {
	if (response.headers.has(X_TSS_SERIALIZED) || response.headers.has(X_TSS_RAW_RESPONSE)) {
		return true
	}

	const contentType = response.headers.get('content-type')

	if (!contentType?.toLowerCase().includes('application/json')) return false

	try {
		const payload: unknown = await response.clone().json()

		return Schema.is(UntaggedServerFnFallback)(payload)
	} catch {
		return false
	}
}

/**
 * Client fetch for every server-function call. Rejects responses Start did not
 * produce so an intermediary's JSON body is never read as a server-fn result
 * and its HTML is never shown as an error message.
 */
export const serverFnFetch: CustomFetch = async (input, init) => {
	const response = await fetch(input, init)

	if (await isStartServerFnResponse(response)) return response

	console.warn('Unexpected response from a server function', {
		status: response.status,
		contentType: response.headers.get('content-type'),
	})

	throw new UserFacingError(UNEXPECTED_ERROR_MESSAGE)
}

/**
 * Tags every server-function rejection as user-facing so forms and toasts can
 * show the sanitized server message, while client and transport bugs keep
 * their technical text out of the UI. The server boundary sends safe copy as a
 * tagged object because the Error serializer keeps only a message; any other
 * rejection is unexpected and falls back to generic copy.
 */
export const markServerFnErrors = createMiddleware({type: 'function'}).client(async ({next}) => {
	try {
		return await next()
	} catch (error) {
		if (error instanceof Response || isNotFound(error) || error instanceof UserFacingError) {
			throw error
		}

		if (Schema.is(UserFacingServerErrorSchema)(error)) {
			throw new UserFacingError(error.userFacingMessage, {cause: error})
		}

		throw new UserFacingError(UNEXPECTED_ERROR_MESSAGE, {cause: error})
	}
})
