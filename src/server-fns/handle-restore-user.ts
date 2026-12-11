import {createServerFn} from '@tanstack/react-start'
import {Schema} from 'effect'

import {dbLayer} from '#/db/index.ts'
import {authLayer} from '#/db/ops/auth/_auth-layer.ts'
import {
	RestoreAlreadyCompletedError,
	RestoreLinkExpiredError,
} from '#/db/ops/auth/users/_restore-user-errors.ts'
import {restoreUser} from '#/db/ops/auth/users/restore-user.ts'
import {emailLayer} from '#/email/layer.ts'
import {RestoreUserCredentials} from '#/isomorphic/validations/auth.ts'
import {runOp} from '#/middleware/_run-op.server.ts'
import {setAuthCookies} from '#/middleware/_set-auth-cookies.ts'
import {rateLimit} from '#/middleware/rate-limit.ts'
import {requireAnon} from '#/middleware/require-anon.ts'

/**
 * Signed-out restore of a removed User from a restore grant. A successful restore mints a
 * sign-in-like session unless a live User ban withholds it; the response tells
 * the page which state to show. Terminal link states are returned as outcomes
 * so the page can stop asking for a code.
 */
export const handleRestoreUser = createServerFn({method: 'POST'})
	.middleware([rateLimit, requireAnon])
	.validator(Schema.toStandardSchemaV1(RestoreUserCredentials))
	.handler(async ({data, context}) => {
		const {ipAddress, userAgent, country, city, region, timezone, anon} = context

		try {
			const result = await runOp({
				op: restoreUser,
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

			if (result.session && result.access)
				setAuthCookies({access: result.access, session: result.session})

			return {
				outcome: 'restored' as const,
				bannedUntil: result.bannedUntil,
				signedIn: Boolean(result.session && result.access),
			}
		} catch (error) {
			if (Schema.is(RestoreLinkExpiredError)(error))
				return {outcome: 'link_expired' as const, message: error.message}

			if (Schema.is(RestoreAlreadyCompletedError)(error))
				return {outcome: 'already_restored' as const, message: error.message}

			throw error
		}
	})
