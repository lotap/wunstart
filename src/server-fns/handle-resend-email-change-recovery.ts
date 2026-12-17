import {createServerFn} from '@tanstack/react-start'
import {Schema} from 'effect'

import {dbLayer} from '#/db/index.ts'
import {authLayer} from '#/db/ops/auth/_auth-layer.ts'
import {resendEmailChangeRecovery} from '#/db/ops/auth/users/resend-email-change-recovery.ts'
import {emailLayer} from '#/email/layer.ts'
import {EmailCredentials} from '#/isomorphic/validations/auth.ts'
import {runOp} from '#/middleware/_run-op.server.ts'
import {rateLimit} from '#/middleware/rate-limit.ts'
import {requireAnon} from '#/middleware/require-anon.ts'

/**
 * Requests a fresh recovery code for an anchor address. The response body and
 * status are the same whether or not an anchor exists, so the payload cannot
 * confirm one. Delivery timing still differs when an anchor awaits render and
 * send; that narrow residual oracle is accepted (see the op).
 */
export const handleResendEmailChangeRecovery = createServerFn({method: 'POST'})
	.middleware([rateLimit, requireAnon])
	.validator(Schema.toStandardSchemaV1(EmailCredentials))
	.handler(async ({data, context}) => {
		const {ipAddress, timezone, anon} = context

		await runOp({
			op: resendEmailChangeRecovery,
			data: {
				input: data,
				ipAddress,
				timezone,
				anonTokenPayload: anon,
			},
			layers: [authLayer, dbLayer, emailLayer],
		})

		return {ok: true}
	})
