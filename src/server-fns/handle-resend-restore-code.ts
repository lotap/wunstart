import {createServerFn} from '@tanstack/react-start'
import {Schema} from 'effect'

import {dbLayer} from '#/db/index.ts'
import {authLayer} from '#/db/ops/auth/_auth-layer.ts'
import {resendRestoreCode} from '#/db/ops/auth/users/resend-restore-code.ts'
import {emailLayer} from '#/email/layer.ts'
import {RestoreGrantCredentials} from '#/isomorphic/validations/auth.ts'
import {runOp} from '#/middleware/_run-op.server.ts'
import {rateLimit} from '#/middleware/rate-limit.ts'
import {requireAnon} from '#/middleware/require-anon.ts'

/**
 * Requests a fresh restore code for one grant. The response is identical whether
 * or not the grant exists; only the inbox owner learns anything from delivery.
 * The one-minute floor and the auth attempt allowance bound repeats.
 */
export const handleResendRestoreCode = createServerFn({method: 'POST'})
	.middleware([rateLimit, requireAnon])
	.validator(Schema.toStandardSchemaV1(RestoreGrantCredentials))
	.handler(async ({data, context}) => {
		const {ipAddress, userAgent, country, city, region, timezone, anon} = context

		await runOp({
			op: resendRestoreCode,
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

		return {ok: true as const}
	})
