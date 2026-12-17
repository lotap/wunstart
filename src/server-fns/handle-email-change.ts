import {createServerFn} from '@tanstack/react-start'
import {DateTime, Schema} from 'effect'

import {dbLayer} from '#/db/index.ts'
import {authLayer} from '#/db/ops/auth/_auth-layer.ts'
import {emailChange} from '#/db/ops/auth/users/email-change.ts'
import {emailLayer} from '#/email/layer.ts'
import {EmailChangeCredentials} from '#/isomorphic/validations/auth.ts'
import {runOpClearingDeadSession} from '#/middleware/_run-op.server.ts'
import {setAuthCookies} from '#/middleware/_set-auth-cookies.ts'
import {rateLimit} from '#/middleware/rate-limit.ts'
import {requireAuth} from '#/middleware/require-auth.ts'

export const handleEmailChange = createServerFn({method: 'POST'})
	.middleware([rateLimit, requireAuth])
	.validator(Schema.toStandardSchemaV1(EmailChangeCredentials))
	.handler(
		async ({
			data,
			context: {
				ipAddress,
				userAgent,
				country,
				city,
				region,
				timezone,
				auth: {userId, sudoExpiresAt, refreshToken},
			},
		}) => {
			const {reissued, signOutOtherSessions} = await runOpClearingDeadSession({
				op: emailChange,
				data: {
					input: data,
					ipAddress,
					userAgent,
					country,
					city,
					region,
					timezone,
					userId,
					sudoExpiresAt,
					refreshToken,
				},
				layers: [authLayer, dbLayer, emailLayer],
			})

			/**
			 * The recovery anchor is an email address the account left, so signing
			 * out other sessions is the default. Never return the refresh token or
			 * session row to the client; they only travel as httpOnly cookies.
			 */
			if (reissued) {
				setAuthCookies({access: reissued.access, session: reissued.session})
			}

			return {
				signOutOtherSessions,
				sudoExpiresAt: reissued ? DateTime.toDate(reissued.sudoExpiresAt) : undefined,
			}
		},
	)
