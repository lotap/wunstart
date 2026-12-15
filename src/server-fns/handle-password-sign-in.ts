import {createServerFn} from '@tanstack/react-start'
import {Schema} from 'effect'

import {dbLayer} from '#/db/index.ts'
import {authLayer} from '#/db/ops/auth/_auth-layer.ts'
import {passwordSignIn} from '#/db/ops/auth/strategies/password/password-sign-in.ts'
import {emailLayer} from '#/email/layer.ts'
import {EmailPasswordCredentials} from '#/isomorphic/validations/auth.ts'
import {runOp} from '#/middleware/_run-op.server.ts'
import {setAuthCookies} from '#/middleware/_set-auth-cookies.ts'
import {rateLimit} from '#/middleware/rate-limit.ts'
import {requireAnon} from '#/middleware/require-anon.ts'

import {rehashPasswordInBackground} from './_rehash-password-in-background.ts'

export const handlePasswordSignIn = createServerFn({method: 'POST'})
	.middleware([rateLimit, requireAnon])
	.validator(Schema.toStandardSchemaV1(EmailPasswordCredentials))
	.handler(
		async ({data, context: {ipAddress, userAgent, country, city, region, timezone, anon}}) => {
			const {access, session, passwordRehash} = await runOp({
				op: passwordSignIn,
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

			if (passwordRehash)
				await rehashPasswordInBackground({
					userId: passwordRehash.userId,
					password: data.password,
					passwordHash: passwordRehash.passwordHash,
				})

			setAuthCookies({access, session})
		},
	)
