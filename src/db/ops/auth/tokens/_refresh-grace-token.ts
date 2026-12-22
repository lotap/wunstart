// `nodeBuiltinImport` suggests Effect's Crypto service, which needs a platform
// layer this app does not install. node:crypto is available in both the Workers
// and Node runtimes.
// @effect-diagnostics-next-line nodeBuiltinImport:off
import {timingSafeEqual} from 'node:crypto'

import {Effect, Schema} from 'effect'
import {EncryptJWT, jwtDecrypt} from 'jose'

import {RefreshGraceTokenSecretsConfig} from '../_auth-layer.ts'
import {
	generateSaltedKey,
	getKeyFromSecretsMap,
	JwtHandlerError,
	logTokenMintFailureCause,
	TokenMintError,
	tokenMintFailure,
} from './_jwt-utils.ts'
import {generateNonce} from './_refresh-token.ts'

const alg = 'dir'
const enc = 'A256GCM'

const RefreshGraceTokenPayload = Schema.Struct({
	previousNonce: Schema.String,
	nonce: Schema.String,
	generation: Schema.Int,
})

/** Constant-time comparison for grace-slot nonces */
export const noncesMatch = (a: string, b: string) => {
	const encoder = new TextEncoder()
	const left = encoder.encode(a)
	const right = encoder.encode(b)

	if (left.byteLength !== right.byteLength) return false

	return timingSafeEqual(left, right)
}

/**
 * Encrypts a successive nonce into a JWE under the dedicated grace-token secret
 * set. Kept separate from nonce hashing so the deploy gate can verify the
 * purpose config and round trip without a hashing runtime.
 */
export const encryptRefreshGraceToken = Effect.fn('encryptRefreshGraceToken')(function* ({
	generation,
	previousNonce,
	nonce,
}: (typeof RefreshGraceTokenPayload)['Type']) {
	const {secretsEntries} = yield* RefreshGraceTokenSecretsConfig
	const {keyId, salt, key} = yield* generateSaltedKey(secretsEntries, 'refresh-grace')

	return yield* Effect.tryPromise({
		try: () =>
			new EncryptJWT({previousNonce, nonce, generation})
				.setProtectedHeader({alg, enc, kid: keyId, s: salt})
				.encrypt(key, {crit: {kid: true, s: true}}),
		catch: (cause) => new TokenMintError({operation: 'encrypt', cause}),
	}).pipe(
		Effect.tapError((error) => logTokenMintFailureCause(error.operation, error.cause)),
		Effect.mapError((error) => tokenMintFailure(error.operation)),
	)
})

/**
 * Generates and encrypts a successive nonce into a jwe so it can be stored AND
 * extracted from the db without storing it as plaintext.
 *
 * Uses a dedicated key ring (`REFRESH_GRACE_TOKEN_SECRETS`) rather than the refresh
 * signing secrets, so a combined leak of the signing secrets and the database cannot
 * recover the plaintext successor nonce from the grace slot.
 *
 * The successive nonce allows refresh token reuse within a time window, preventing
 * sign-in issues from network latency or races.
 */
export const generateRefreshGraceToken = Effect.fn('generateRefreshGraceToken')(function* ({
	generation,
	previousNonce,
}: Omit<(typeof RefreshGraceTokenPayload)['Type'], 'nonce'>) {
	const {nonce, nonceHash} = yield* generateNonce()
	const token = yield* encryptRefreshGraceToken({generation, previousNonce, nonce})

	return {
		token,
		nonce,
		nonceHash,
	}
})

/** Decrypts a grace token produced by {@link generateRefreshGraceToken} */
export const extractRefreshGraceToken = Effect.fn('extractRefreshGraceToken')(function* (
	token: string,
) {
	const {secretsMap} = yield* RefreshGraceTokenSecretsConfig

	const {payload} = yield* Effect.tryPromise({
		try: () =>
			jwtDecrypt(token, getKeyFromSecretsMap(secretsMap, 'refresh-grace'), {
				// One contract with the mint: `alg` is `dir` and `enc` is `A256GCM`.
				// Decrypt must accept only those, so a forged header cannot pick another.
				keyManagementAlgorithms: ['dir'],
				contentEncryptionAlgorithms: [enc],
			}),
		catch: (cause) => new JwtHandlerError({operation: 'decrypt', cause}),
	})

	return yield* Schema.decodeUnknownEffect(RefreshGraceTokenPayload)(payload).pipe(
		Effect.mapError((cause) => new JwtHandlerError({operation: 'parse', cause})),
	)
})
