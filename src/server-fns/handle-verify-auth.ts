// oxlint-disable wunstart/server-fn-builders -- session probe must accept both signed-in and Anon callers
import {createServerFn} from '@tanstack/react-start'
import {DateTime} from 'effect'

/** Reports the caller’s sign-in state and sudo lease; an Anon caller gets null. */
export const handleVerifyAuth = createServerFn({method: 'POST'}).handler(
	async ({context: {auth}}) => {
		if (!auth) return null

		const {sudoExpiresAt} = auth

		/**
		 * The client never receives db ids; server fns unwrap the identity from
		 * the cookie and only return client-relevant state
		 */
		return {sudoExpiresAt: sudoExpiresAt ? DateTime.toDate(sudoExpiresAt) : undefined}
	},
)
