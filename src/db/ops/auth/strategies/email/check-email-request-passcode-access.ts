import {Effect} from 'effect'

import {createOpsFn} from '#/db/ops/_create-ops-fn.ts'

import {assertEmailRequestPasscodeAllowed} from './_request-passcode-access.ts'

/**
 * Pre-registration ban check for an unregistered passcode request. The
 * handler runs it before `registerAnon`, so a refused caller leaves no Anon
 * row; the request op repeats the check after registration.
 */
const _checkEmailRequestPasscodeAccess = Effect.fn('checkEmailRequestPasscodeAccess')(function* ({
	email,
	ipAddress,
}: {
	email: string
	ipAddress: string
}) {
	yield* assertEmailRequestPasscodeAllowed({email, ipAddress})

	return {ok: true as const}
})

export const checkEmailRequestPasscodeAccess = createOpsFn({
	fn: _checkEmailRequestPasscodeAccess,
	label: 'AUTH_STRATEGIES_EMAIL_CHECK_EMAIL_REQUEST_PASSCODE_ACCESS',
	logOnSuccess: false,
})
