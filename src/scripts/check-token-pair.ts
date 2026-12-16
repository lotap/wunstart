import {ConfigProvider, DateTime, Effect, Layer, Option, Schema} from 'effect'

import {dbLayer} from '#/db/index.ts'
import {
	AccessTokenSecretsConfig,
	AnonTokenSecretsConfig,
	authLayer,
	RefreshGraceTokenSecretsConfig,
	RefreshTokenSecretsConfig,
} from '#/db/ops/auth/_auth-layer.ts'
import {generateAccessToken} from '#/db/ops/auth/tokens/_access-token.ts'
import {extractAnonTokenPayload, generateAnonToken} from '#/db/ops/auth/tokens/_anon-token.ts'
import {generateRefreshToken} from '#/db/ops/auth/tokens/_refresh-token.ts'
import {DeadSessionError} from '#/db/ops/auth/tokens/token-error.ts'
import {verifyAccess} from '#/db/ops/auth/tokens/verify-access.ts'

/**
 * Pair-binding gate for the access and refresh cookies, plus purpose-config
 * isolation for every token secret set.
 *
 * The access token and refresh token must name the same session. This exercises
 * `verifyAccess` with matching, mismatched, invalid, and expired refresh tokens,
 * and exercises each token purpose against its own distinct test secret so a
 * cross-purpose config/purpose mix-up fails instead of passing because all four
 * values are identical. It needs no database or `.env` values because the test
 * secrets are supplied in-process and failure logging is disabled.
 *
 * Runs through `check:token-pair` and the full `check` gate.
 */

const TEST_KIDS = {
	access: 'access-kid',
	anon: 'anon-kid',
	refresh: 'refresh-kid',
	refreshGrace: 'grace-kid',
} as const

const configLayer = ConfigProvider.layer(
	ConfigProvider.fromUnknown({
		ACCESS_TOKEN_SECRETS: `${TEST_KIDS.access}:access-secret`,
		ANON_TOKEN_SECRETS: `${TEST_KIDS.anon}:anon-secret`,
		DATABASE_URL: 'postgres://test:test@127.0.0.1:1/test',
		REFRESH_GRACE_TOKEN_SECRETS: `${TEST_KIDS.refreshGrace}:grace-secret`,
		REFRESH_TOKEN_SECRETS: `${TEST_KIDS.refresh}:refresh-secret`,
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

const TokenHeader = Schema.Struct({kid: Schema.String})

/** Reads the unencrypted protected-header `kid` from a compact JWS/JWE. */
const tokenHeaderKid = (token: string) => {
	const header = token.split('.')[0]

	if (!header) return null

	try {
		const parsed: unknown = JSON.parse(Buffer.from(header, 'base64url').toString('utf8'))
		const decoded = Schema.decodeUnknownOption(TokenHeader)(parsed)

		return Option.isSome(decoded) ? decoded.value.kid : null
	} catch {
		return null
	}
}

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

	const anon = yield* generateAnonToken({id: USER_A, createdAt: now})

	const verify = (refreshToken: string) =>
		verifyAccess({
			token: access.token,
			refreshToken,
			ipAddress: '127.0.0.1',
			logOnFailure: false,
		})

	const accessConfig = yield* AccessTokenSecretsConfig
	const anonConfig = yield* AnonTokenSecretsConfig
	const refreshConfig = yield* RefreshTokenSecretsConfig
	const refreshGraceConfig = yield* RefreshGraceTokenSecretsConfig

	return {
		accessKid: tokenHeaderKid(access.token),
		anonKid: tokenHeaderKid(anon.token),
		refreshKid: tokenHeaderKid(matchingRefresh),
		configKids: {
			access: accessConfig.secretsEntries[0]?.[0] ?? null,
			anon: anonConfig.secretsEntries[0]?.[0] ?? null,
			refresh: refreshConfig.secretsEntries[0]?.[0] ?? null,
			refreshGrace: refreshGraceConfig.secretsEntries[0]?.[0] ?? null,
		},
		anonRoundTrip: yield* classify(extractAnonTokenPayload(anon.token)),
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
				label: 'purpose configs map to distinct secrets',
				pass:
					results.configKids.access === TEST_KIDS.access &&
					results.configKids.anon === TEST_KIDS.anon &&
					results.configKids.refresh === TEST_KIDS.refresh &&
					results.configKids.refreshGrace === TEST_KIDS.refreshGrace,
			},
			{
				label: 'access token uses access config',
				pass: results.accessKid === TEST_KIDS.access,
			},
			{
				label: 'refresh token uses refresh config',
				pass: results.refreshKid === TEST_KIDS.refresh,
			},
			{
				label: 'anon token uses anon config',
				pass: results.anonKid === TEST_KIDS.anon,
			},
			{
				label: 'anon round trip',
				pass: results.anonRoundTrip.ok && results.anonRoundTrip.value.id === USER_A,
			},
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
