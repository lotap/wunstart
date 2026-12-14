import {createMiddleware} from '@tanstack/react-start'
import {getCookie} from '@tanstack/react-start/server'
import {DateTime, Effect, Schema} from 'effect'

import {dbLayer} from '#/db/index.ts'
import {authLayer} from '#/db/ops/auth/_auth-layer.ts'
import {ANON_TOKEN_RENEWAL_MILLISECONDS} from '#/db/ops/auth/anons/consts.ts'
import {signAnon} from '#/db/ops/auth/tokens/sign-anon.ts'
import {AuthTokenError} from '#/db/ops/auth/tokens/token-error.ts'
import type {verifyAnon as verifyAnonOpType} from '#/db/ops/auth/tokens/verify-anon.ts'
import {RateLimitError} from '#/db/ops/rate-limit-error.ts'

import {SERVICE_UNAVAILABLE_MESSAGE} from './_messages.ts'
import {runOp} from './_run-op.server.ts'
import {ANON_TOKEN_COOKIE_NAME, setAnonCookie} from './_set-anon-cookie.ts'
import {KnownServerError, throwKnownServerError} from './known-server-error.ts'
import {verifyAuth} from './verify-auth.ts'

/**
 * `anon` is the verified anon payload or null. Verification failures that are not
 * token verdicts throw 503, so a handler never sees an unknown identity.
 */
export type AnonContext = {
	anon:
		| Effect.Success<ReturnType<typeof verifyAnonOpType>>
		| Effect.Success<ReturnType<typeof signAnon>>['payload']
		| null
}

export const verifyAnon = createMiddleware({type: 'function'})
	.middleware([verifyAuth])
	.server(async ({next, context: {auth, ipAddress, userAgent, country, city, region}}) => {
		if (auth) {
			// SAFETY: authenticated requests never get an anon identity.
			return next({context: {anon: null} as AnonContext})
		}

		const anonToken = getCookie(ANON_TOKEN_COOKIE_NAME)

		if (anonToken) {
			/** Dynamically import verifyAnon op because it relies on injecting env values into the cf worker */
			const {verifyAnon: verifyAnonOp} = await import('#/db/ops/auth/tokens/verify-anon.ts')

			try {
				const payload = await runOp({
					op: verifyAnonOp,
					data: {token: anonToken, ipAddress},
					layers: [authLayer, dbLayer],
				})

				/**
				 * Sliding lifetime: re-sign a verified token that is older than the
				 * renewal interval, keeping the same identity. The token can approach
				 * the cookie budget, so renewal is throttled instead of re-signing on
				 * every server function.
				 */
				if (
					DateTime.toEpochMillis(DateTime.nowUnsafe()) - DateTime.toEpochMillis(payload.iat) >=
					ANON_TOKEN_RENEWAL_MILLISECONDS
				) {
					try {
						const renewed = await runOp({
							op: signAnon,
							data: {existingData: payload, ipAddress, userAgent, country, city, region},
							layers: [authLayer, dbLayer],
						})

						setAnonCookie(renewed.token)

						// SAFETY: renewed.payload is the re-signed server-verified identity.
						return next({
							context: {anon: renewed.payload} as AnonContext,
						})
					} catch (error) {
						if (error instanceof KnownServerError) throw error

						/** Renewal is best-effort; the verified token is still usable until its own expiry */
					}
				}

				// SAFETY: payload is the server-verified verifyAnon result.
				return next({context: {anon: payload} as AnonContext})
			} catch (error) {
				if (error instanceof KnownServerError) throw error

				/**
				 * Infrastructure failure. Throw 503 rather than issuing a fresh
				 * identity.
				 */
				if (!Schema.is(AuthTokenError)(error) && !Schema.is(RateLimitError)(error)) {
					throwKnownServerError(503, SERVICE_UNAVAILABLE_MESSAGE)
				}

				/** Invalid, expired, or rate-limited anon token. Fall through and issue a fresh one */
			}
		}

		try {
			const result = await runOp({
				op: signAnon,
				data: {ipAddress, userAgent, country, city, region},
				layers: [authLayer, dbLayer],
			})

			setAnonCookie(result.token)

			// SAFETY: result.payload is the freshly-issued signAnon identity.
			return next({context: {anon: result.payload} as AnonContext})
		} catch (error) {
			if (error instanceof KnownServerError) throw error

			/** signAnon cannot produce identity failures. Any other failure is infrastructure. */
			throwKnownServerError(503, SERVICE_UNAVAILABLE_MESSAGE)
		}
	})
