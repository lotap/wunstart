import {createServerFn} from '@tanstack/react-start'
import {DateTime} from 'effect'

// oxlint-disable-next-line wunstart/server-fn-guard -- reports the caller’s sign-in state, so both signed-in and Anon callers must pass; every guard requires one state and rejects the other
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
