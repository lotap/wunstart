import {DateTime} from 'effect'

import {createPublicServerFn} from './_create-server-fn.ts'

/**
 * Reports the caller’s sign-in state, so both signed-in and Anon callers must
 * pass; every guarded builder requires one state and rejects the other. This
 * session probe is the deliberately guardless `createPublicServerFn` caller.
 */
export const handleVerifyAuth = createPublicServerFn({method: 'POST'}).handler(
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
