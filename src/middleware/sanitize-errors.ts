import {isNotFound} from '@tanstack/react-router'
import {createMiddleware} from '@tanstack/react-start'
import {setResponseStatus} from '@tanstack/react-start/server'
import {Schema} from 'effect'

import {isOpsError} from '#/db/ops/ops-error.ts'
import {UNEXPECTED_ERROR_MESSAGE} from '#/isomorphic/messages.ts'
import type {UserFacingServerError} from '#/isomorphic/server-fn-error.ts'

import {KnownServerError} from './known-server-error.ts'

type SanitizedFailure = {message: string; status: number; unexpected: boolean}

/**
 * Map a thrown error to the copy and status the client receives: ops errors
 * keep their client-safe message at 422, KnownServerError keeps its carried
 * status and message, and everything else becomes generic 500 copy flagged
 * as unexpected for the caller to log.
 */
function sanitizeFailure(cause: unknown): SanitizedFailure {
	/**
	 * Ops errors conform to the ops-error contract: their message is
	 * client-safe and their cause is retained for diagnostics. The branch
	 * tests that contract with `isOpsError`, not a class roster, so every
	 * conformer is covered.
	 */
	if (isOpsError(cause)) return {status: 422, message: cause.message, unexpected: false}

	/**
	 * The status the caller chose is what the error response carries. Only an
	 * ops error is rewritten to 422.
	 */
	if (Schema.is(KnownServerError)(cause)) {
		return {status: cause.status, message: cause.message, unexpected: false}
	}

	return {status: 500, message: UNEXPECTED_ERROR_MESSAGE, unexpected: true}
}

/** Sanitizes errors thrown outside a server function (router requests). */
export const sanitizeErrors = createMiddleware().server(async ({next}) => {
	try {
		return await next()
	} catch (cause) {
		if (cause instanceof Response || isNotFound(cause)) throw cause

		const failure = sanitizeFailure(cause)
		setResponseStatus(failure.status)

		throw new Error(failure.message, {cause})
	}
})

/**
 * Sanitizes server-function handler and middleware rejections. The framework
 * turns those into an error result before request middleware sees a throw, so
 * the function boundary needs its own pass to keep internal messages off the
 * client and to set the status on an otherwise 200 error envelope. The safe
 * message travels as a tagged object so the client can distinguish it from a
 * framework or transport error.
 */
export const sanitizeServerFnErrors = createMiddleware({type: 'function'}).server(
	async ({next, serverFnMeta}) => {
		try {
			return await next()
		} catch (cause) {
			if (cause instanceof Response || isNotFound(cause)) throw cause

			const failure = sanitizeFailure(cause)
			setResponseStatus(failure.status)

			if (failure.unexpected) {
				console.error(`Unexpected error in server function ${serverFnMeta.name}`, cause)
			}

			const safeError: UserFacingServerError = {userFacingMessage: failure.message}
			throw safeError
		}
	},
)
