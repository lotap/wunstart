import {createServerFn} from '@tanstack/react-start'
import {Schema} from 'effect'

import {dbLayer} from '#/db/index.ts'
import {authLayer} from '#/db/ops/auth/_auth-layer.ts'
import {recoverEmailChange} from '#/db/ops/auth/users/recover-email-change.ts'
import {emailLayer} from '#/email/layer.ts'
import {EmailChangeRecoveryCredentials} from '#/isomorphic/validations/auth.ts'
import {runOp} from '#/middleware/_run-op.server.ts'
import {rateLimit} from '#/middleware/rate-limit.ts'
import {requireAnon} from '#/middleware/require-anon.ts'

/**
 * Signed-out revert of an email change. The anchor and its recovery code prove
 * inbox control of the address the account left; no session is issued, because
 * every session is archived by the revert. Any password is cleared, so the
 * owner returns through a passcode and sets a new one.
 */
export const handleRecoverEmailChange = createServerFn({method: 'POST'})
	.middleware([rateLimit, requireAnon])
	.validator(Schema.toStandardSchemaV1(EmailChangeRecoveryCredentials))
	.handler(async ({data, context}) => {
		const {ipAddress, userAgent, country, city, region, timezone, anon} = context

		const result = await runOp({
			op: recoverEmailChange,
			data: {
				input: data,
				ipAddress,
				userAgent,
				country,
				city,
				region,
				timezone,
				anonTokenPayload: anon,
			},
			layers: [authLayer, dbLayer, emailLayer],
		})

		return {ok: true, passwordRemoved: result.passwordRemoved}
	})
