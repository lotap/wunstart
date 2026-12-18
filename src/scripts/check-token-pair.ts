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
import {
	encryptRefreshGraceToken,
	extractRefreshGraceToken,
	noncesMatch,
} from '#/db/ops/auth/tokens/_refresh-grace-token.ts'
import {generateRefreshToken} from '#/db/ops/auth/tokens/_refresh-token.ts'
import {DeadSessionError} from '#/db/ops/auth/tokens/token-error.ts'
import {verifyAccess} from '#/db/ops/auth/tokens/verify-access.ts'
import {parseTokenSecrets} from '#/lib/token-secrets.ts'

/**
 * Pair-binding gate for the access and refresh cookies, plus token-secret
 * parser validation and purpose-config isolation for every secret set.
 *
 * The access token and refresh token must name the same session. This exercises
 * `verifyAccess` with matching, mismatched, invalid, and expired refresh tokens,
 * exercises each token purpose against its own distinct test secret (including
 * encrypting and extracting the refresh grace JWE), and checks that one
 * purpose's token is not read as another so a cross-purpose config/purpose
 * mix-up fails instead of passing because all four values are identical. It
 * needs no database or `.env` values because the test secrets are supplied
 * in-process and failure logging is disabled.
 *
 * Runs through `check:token-pair` and the full `check` gate.
 */

const TEST_KEY_IDS = {
	access: 'access-key-id',
	anon: 'anon-key-id',
	refresh: 'refresh-key-id',
	refreshGrace: 'grace-key-id',
} as const

const configLayer = ConfigProvider.layer(
	ConfigProvider.fromUnknown({
		ACCESS_TOKEN_SECRETS: `${TEST_KEY_IDS.access}:access-secret`,
		ANON_TOKEN_SECRETS: `${TEST_KEY_IDS.anon}:anon-secret`,
		DATABASE_URL: 'postgres://test:test@127.0.0.1:1/test',
		REFRESH_GRACE_TOKEN_SECRETS: `${TEST_KEY_IDS.refreshGrace}:grace-secret`,
		REFRESH_TOKEN_SECRETS: `${TEST_KEY_IDS.refresh}:refresh-secret`,
	}),
)

const layer = Layer.mergeAll(
	authLayer.pipe(Layer.provide(configLayer)),
	dbLayer.pipe(Layer.provide(configLayer)),
)

const USER_A = '00000000-0000-4000-8000-000000000000'
const SESSION_A = '00000000-0000-4000-8000-000000000001'
const SESSION_B = '00000000-0000-4000-8000-000000000002'
const GRACE_PREVIOUS_NONCE = 'a'.repeat(43)
const GRACE_NONCE = 'b'.repeat(43)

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

/** Reads the key id from the unencrypted JWT `kid` header of a compact JWS/JWE. */
const tokenHeaderKeyId = (token: string) => {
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

	const graceToken = yield* encryptRefreshGraceToken({
		generation: 2,
		previousNonce: GRACE_PREVIOUS_NONCE,
		nonce: GRACE_NONCE,
	})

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
		accessKeyId: tokenHeaderKeyId(access.token),
		anonKeyId: tokenHeaderKeyId(anon.token),
		refreshKeyId: tokenHeaderKeyId(matchingRefresh),
		graceKeyId: tokenHeaderKeyId(graceToken),
		configKeyIds: {
			access: accessConfig.secretsEntries[0]?.[0] ?? null,
			anon: anonConfig.secretsEntries[0]?.[0] ?? null,
			refresh: refreshConfig.secretsEntries[0]?.[0] ?? null,
			refreshGrace: refreshGraceConfig.secretsEntries[0]?.[0] ?? null,
		},
		anonRoundTrip: yield* classify(extractAnonTokenPayload(anon.token)),
		graceRoundTrip: yield* classify(extractRefreshGraceToken(graceToken)),
		refreshAsAnon: yield* classify(extractAnonTokenPayload(matchingRefresh)),
		accessAsGrace: yield* classify(extractRefreshGraceToken(access.token)),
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
				label: 'token-secret parser rejects duplicate ids',
				pass: !parseTokenSecrets('same:one,same:two').ok,
			},
			{
				label: 'token-secret parser caps serialized key id bytes',
				pass:
					parseTokenSecrets(`${'é'.repeat(64)}:secret`).ok &&
					!parseTokenSecrets(`${'é'.repeat(65)}:secret`).ok,
			},
			{
				label: 'purpose configs map to distinct secrets',
				pass:
					results.configKeyIds.access === TEST_KEY_IDS.access &&
					results.configKeyIds.anon === TEST_KEY_IDS.anon &&
					results.configKeyIds.refresh === TEST_KEY_IDS.refresh &&
					results.configKeyIds.refreshGrace === TEST_KEY_IDS.refreshGrace,
			},
			{
				label: 'access token uses access config',
				pass: results.accessKeyId === TEST_KEY_IDS.access,
			},
			{
				label: 'refresh token uses refresh config',
				pass: results.refreshKeyId === TEST_KEY_IDS.refresh,
			},
			{
				label: 'anon token uses anon config',
				pass: results.anonKeyId === TEST_KEY_IDS.anon,
			},
			{
				label: 'refresh grace token uses grace config',
				pass: results.graceKeyId === TEST_KEY_IDS.refreshGrace,
			},
			{
				label: 'anon round trip',
				pass: results.anonRoundTrip.ok && results.anonRoundTrip.value.id === USER_A,
			},
			{
				label: 'refresh grace round trip',
				pass:
					results.graceRoundTrip.ok &&
					results.graceRoundTrip.value.generation === 2 &&
					noncesMatch(results.graceRoundTrip.value.previousNonce, GRACE_PREVIOUS_NONCE) &&
					noncesMatch(results.graceRoundTrip.value.nonce, GRACE_NONCE),
			},
			{
				label: 'refresh token is not an anon token',
				pass: !results.refreshAsAnon.ok,
			},
			{
				label: 'access token is not a grace token',
				pass: !results.accessAsGrace.ok,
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
