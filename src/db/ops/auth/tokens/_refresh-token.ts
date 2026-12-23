// `nodeBuiltinImport` suggests Effect's Crypto service, which needs a platform
// layer this app does not install. node:crypto is available in both the Workers
// and Node runtimes.
// @effect-diagnostics-next-line nodeBuiltinImport:off
import {createHash, randomBytes, timingSafeEqual} from 'node:crypto'

import {DateTime, Effect, Schema} from 'effect'
import {jwtVerify, SignJWT} from 'jose'

import {DateTimeUtcFromSeconds, UUID} from '#/db/helpers/validators.ts'

import {RefreshTokenSecretsConfig} from '../_auth-layer.ts'
import {
	generateSaltedKey,
	getKeyFromSecretsMap,
	JwtHandlerError,
	logTokenMintFailureCause,
	TokenMintError,
	tokenMintFailure,
} from './_jwt-utils.ts'

/** Set the algorithm for the JWS */
const alg = 'HS256'

/** Generates a random base64url nonce and its SHA-256 hash. */
export const generateNonce = () => {
	const nonce = randomBytes(32).toString('base64url')
	const nonceHash = createHash('sha256').update(nonce).digest('hex')

	return {nonce, nonceHash}
}

/** A generated refresh nonce paired with its SHA-256 hash */
export type NonceWithHash = ReturnType<typeof generateNonce>

/** Constant-time check of a presented nonce against a stored SHA-256 digest. */
export const checkNonceHash = (nonce: string, nonceHash: string) => {
	const presented = createHash('sha256').update(nonce).digest()
	const stored = Buffer.from(nonceHash, 'hex')

	return presented.byteLength === stored.byteLength && timingSafeEqual(presented, stored)
}

/**
 * Payload of refresh token. Handles transformations between DateTimes and numbers/strings
 * `generation` is signed so stale generations can be classified without retaining old nonce hashes
 */
const RefreshTokenPayload = Schema.Struct({
	exp: DateTimeUtcFromSeconds,
	sessionId: UUID,
	nonce: Schema.String,
	generation: Schema.Int,
})

export type RefreshTokenPayloadCustomClaims = Omit<(typeof RefreshTokenPayload)['Type'], 'exp'>

/**
 * Generates a JSON Web Signature (JWS) token with a random nonce.
 * This implementation generates a unique salt per token that is stored in a custom `s` header.
 * Using a unique salt per token mitigates some risks of rainbow table attacks and limits exposure if the derived key is compromised
 *
 * The nonce must come from {@link generateNonce} so the stored hash and the
 * signed token agree
 */
export const generateRefreshToken = Effect.fn('generateRefreshToken')(function* ({
	exp,
	sessionId,
	generation,
	nonce,
}: {
	exp: DateTime.Utc
	sessionId: string
	generation: number
	nonce: string
}) {
	const {secretsEntries} = yield* RefreshTokenSecretsConfig
	const {keyId, salt, key} = yield* generateSaltedKey(secretsEntries, 'refresh')

	return yield* Effect.tryPromise({
		try: () =>
			new SignJWT({nonce, sessionId, generation})
				.setProtectedHeader({alg, kid: keyId, s: salt})
				.setExpirationTime(DateTime.toDate(exp))
				.sign(key, {crit: {kid: true, s: true}}),
		catch: (cause) => new TokenMintError({operation: 'sign', cause}),
	}).pipe(
		Effect.tapError((error) => logTokenMintFailureCause(error.operation, error.cause)),
		Effect.mapError((error) => tokenMintFailure(error.operation)),
	)
})

/** Verifies the signature of the given JWS token using {@link getKeyFromSecretsMap} and returns its payload */
export const extractRefreshTokenPayload = Effect.fn('extractRefreshTokenPayload')(function* (
	token: Parameters<typeof jwtVerify>[0],
) {
	const {secretsMap} = yield* RefreshTokenSecretsConfig

	const {payload} = yield* Effect.tryPromise({
		try: () => jwtVerify(token, getKeyFromSecretsMap(secretsMap, 'refresh'), {algorithms: [alg]}),
		catch: (cause) => new JwtHandlerError({operation: 'verify', cause}),
	})

	return yield* Schema.decodeUnknownEffect(RefreshTokenPayload)(payload).pipe(
		Effect.mapError((cause) => new JwtHandlerError({operation: 'parse', cause})),
	)
})
