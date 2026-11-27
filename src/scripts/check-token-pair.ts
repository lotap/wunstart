import {ConfigProvider, DateTime, Effect, Layer, Schema} from 'effect'

import {dbLayer} from '#/db/index.ts'
import {authLayer} from '#/db/ops/auth/_auth-layer.ts'
import {generateAccessToken} from '#/db/ops/auth/tokens/_access-token.ts'
import {generateRefreshToken} from '#/db/ops/auth/tokens/_refresh-token.ts'
import {DeadSessionError} from '#/db/ops/auth/tokens/token-error.ts'
import {verifyAccess} from '#/db/ops/auth/tokens/verify-access.ts'

/**
 * Pair-binding gate for the access and refresh cookies.
 *
 * The access token and refresh token must name the same session.
 * This exercises `verifyAccess` with matching, mismatched, invalid, and
 * expired refresh tokens; it needs no database or `.env` values because the
 * test secrets are supplied in-process and failure logging is disabled.
 *
 * Runs through `check:token-pair` and the full `check` gate.
 */

const TEST_SECRETS = 'test-kid:test-secret'

const configLayer = ConfigProvider.layer(
	ConfigProvider.fromUnknown({
		ACCESS_TOKEN_SECRETS: TEST_SECRETS,
		ANON_TOKEN_SECRETS: TEST_SECRETS,
		DATABASE_URL: 'postgres://test:test@127.0.0.1:1/test',
		REFRESH_GRACE_TOKEN_SECRETS: TEST_SECRETS,
		REFRESH_TOKEN_SECRETS: TEST_SECRETS,
	}),
)

const layer = Layer.mergeAll(
	authLayer.pipe(Layer.provide(configLayer)),
	dbLayer.pipe(Layer.provide(configLayer)),
)

const USER_A = '00000000-0000-4000-8000-000000000000'
const SESSION_A = '00000000-0000-4000-8000-000000000001'
const SESSION_B = '00000000-0000-4000-8000-000000000002'

const classify = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
	Effect.match(effect, {
		onFailure: (error) => ({ok: false as const, error}),
		onSuccess: (value) => ({ok: true as const, value}),
	})

const isDeadPair = (result: {ok: boolean; error?: unknown}, failureCause: string) =>
	!result.ok &&
	Schema.is(DeadSessionError)(result.error) &&
	result.error.activity.failureCause === failureCause

const program = Effect.gen(function* () {
	const now = yield* DateTime.now

	const matchingRefresh = yield* generateRefreshToken({
		exp: DateTime.add(now, {days: 1}),
		sessionId: SESSION_A,
		generation: 1,
		nonce: 'a'.repeat(43),
	})

	const otherSessionRefresh = yield* generateRefreshToken({
		exp: DateTime.add(now, {days: 1}),
		sessionId: SESSION_B,
		generation: 1,
		nonce: 'a'.repeat(43),
	})

	const expiredRefresh = yield* generateRefreshToken({
		exp: DateTime.makeUnsafe(0),
		sessionId: SESSION_A,
		generation: 1,
		nonce: 'a'.repeat(43),
	})

	const access = yield* generateAccessToken({
		userId: USER_A,
		sessionId: SESSION_A,
		sudoExpiresAt: now,
	})

	const verify = (refreshToken: string) =>
		verifyAccess({
			token: access.token,
			refreshToken,
			ipAddress: '127.0.0.1',
			logOnFailure: false,
		})

	return {
		matching: yield* classify(verify(matchingRefresh)),
		mismatch: yield* classify(verify(otherSessionRefresh)),
		invalid: yield* classify(verify('not-a-token')),
		expired: yield* classify(verify(expiredRefresh)),
	}
})

async function main() {
	try {
		const results = await Effect.runPromise(program.pipe(Effect.provide(layer)))

		const checks = [
			{
				label: 'matching pair',
				pass: results.matching.ok && results.matching.value.sessionId === SESSION_A,
			},
			{
				label: 'different session',
				pass: isDeadPair(results.mismatch, 'TOKEN_PAIR_MISMATCH'),
			},
			{
				label: 'invalid refresh token',
				pass: isDeadPair(results.invalid, 'INVALID_JWS'),
			},
			{
				label: 'expired refresh token',
				pass: isDeadPair(results.expired, 'EXPIRED_JWS'),
			},
		]

		let failed = false

		for (const check of checks) {
			console.log(`${check.pass ? 'ok  ' : 'FAIL'} ${check.label}`)

			if (!check.pass) failed = true
		}

		if (failed) process.exitCode = 1
	} catch (error) {
		console.error(error)
		process.exitCode = 1
	}
}

void main()
