import {dbLayer} from '#/db/index.ts'
import {authLayer} from '#/db/ops/auth/_auth-layer.ts'
import {emailRequestPasscode} from '#/db/ops/auth/strategies/email/request-passcode.ts'
import {emailLayer} from '#/email/layer.ts'
import {runOpClearingDeadSession} from '#/middleware/_run-op.server.ts'
import {rateLimit} from '#/middleware/rate-limit.ts'

import {createAuthenticatedServerFn} from './_create-server-fn.ts'

/** The address is derived server-side from the session; the client sends no input */
export const handleEmailRequestPasscodeFromSession = createAuthenticatedServerFn({method: 'POST'})
	.middleware([rateLimit])
	.handler(async ({context: {ipAddress, auth}}) => {
		const {expiresAt, resendAvailableAt} = await runOpClearingDeadSession({
			op: emailRequestPasscode,
			data: {
				input: {intent: 'reverify'},
				anonTokenPayload: null,
				ipAddress,
				userId: auth.userId,
				refreshToken: auth.refreshToken,
			},
			layers: [authLayer, dbLayer, emailLayer],
		})

		return {expiresAt, resendAvailableAt}
	})
