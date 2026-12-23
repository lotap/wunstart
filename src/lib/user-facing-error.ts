import {UNEXPECTED_ERROR_MESSAGE} from '#/isomorphic/messages.ts'

/**
 * An error whose message was authored for the user: a sanitized server
 * response or a client-boundary message. Other thrown values are unexpected
 * and must not expose their message as display copy.
 */
export class UserFacingError extends Error {
	constructor(message: string, options?: ErrorOptions) {
		super(message, options)
		this.name = 'UserFacingError'
	}
}

/**
 * Resolve the message to display for a caught error. Unexpected errors are
 * logged for diagnostics and fall back to generic copy.
 */
export function getUserFacingMessage(cause: unknown): string {
	if (cause instanceof UserFacingError) return cause.message

	console.error(cause)

	return UNEXPECTED_ERROR_MESSAGE
}
