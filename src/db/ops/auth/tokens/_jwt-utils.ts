// `nodeBuiltinImport` suggests Effect's Crypto service; it exposes random bytes
// and digests but not the HKDF that key derivation needs. node:crypto provides
// HKDF in both the Workers and Node runtimes.
// @effect-diagnostics-next-line nodeBuiltinImport:off
import {hkdf, randomBytes} from 'node:crypto'

import {Effect, Redacted, Schema} from 'effect'
import {errors, type JWTHeaderParameters} from 'jose'

import {AUTH_INTERNAL_FAILURE_MESSAGE} from '#/db/ops/auth/messages.ts'
import {logFailureCause, opsFailure} from '#/db/ops/ops-error.ts'

/** Operation names recorded on a `JwtHandlerError`. */
const JWT_HANDLER_OPERATIONS = ['sign', 'verify', 'encrypt', 'decrypt', 'parse'] as const

/** Operation names recorded on a token infrastructure failure. */
type TokenInfrastructureOperation = (typeof JWT_HANDLER_OPERATIONS)[number] | 'hkdf'

/**
 * Weight-0 internal ops failure for token infrastructure paths. Mapped before
 * `createOpsFn` so infrastructure failures never log as UNKNOWN baseline
 * weight; meta keeps only the operation.
 */
const tokenInfrastructureFailure = (operation: TokenInfrastructureOperation) =>
	opsFailure({
		failureCause: 'INTERNAL_ERROR',
		rateAllowance: Infinity,
		meta: {operation},
		message: AUTH_INTERNAL_FAILURE_MESSAGE,
	})

/** Ops failure for a token-mint infrastructure failure (HKDF, sign, encrypt). */
export const tokenMintFailure = (operation: 'sign' | 'encrypt' | 'hkdf') =>
	tokenInfrastructureFailure(operation)

/**
 * Diagnostic cause log for a mint failure; activity meta keeps only the
 * operation and `createOpsFn` writes the Activity row separately.
 */
export const logTokenMintFailureCause = (operation: 'sign' | 'encrypt' | 'hkdf', cause: unknown) =>
	logFailureCause('Token mint failed', operation, cause)

/** Infrastructure failure while deriving a token key. */
class JwtKeyDerivationError extends Schema.TaggedError<
	JwtKeyDerivationError,
	{readonly brand: unique symbol}
>()('JwtKeyDerivationError', {cause: Schema.Defect()}) {}

/** Intermediate mint-side error carrying the raw cause before weight-0 mapping. */
export class TokenMintError extends Schema.TaggedError<
	TokenMintError,
	{readonly brand: unique symbol}
>()('TokenMintError', {
	operation: Schema.Literals(['sign', 'encrypt'] as const),
	cause: Schema.Defect(),
}) {}

/**
 * HKDF `info` tag binding a key to one token type, supplied by the verifier
 * rather than the token: a key derived for one type cannot verify or decrypt
 * another, even if a key ring is shared or misconfigured.
 *
 * Changing a tag invalidates tokens of that type minted before the change.
 */
export type TokenPurpose = 'access' | 'refresh' | 'refresh-grace' | 'anon'

/**
 * Derives a token’s key from the configured secret instead of using the secret
 * directly. That keeps a leaked key from revealing the secret. The salt makes
 * each token’s key unique, so a leaked key does not work on other tokens. The
 * purpose is part of the derivation; see {@link TokenPurpose}.
 *
 * The derivation doesn’t add randomness, so an attacker can still brute-force a
 * weak secret by re-deriving with the public salt.
 */
export function deriveHashKey({
	secret,
	salt,
	purpose,
}: {
	secret: Parameters<typeof hkdf>[1]
	salt: Parameters<typeof hkdf>[2]
	purpose: TokenPurpose
}) {
	return Effect.callback<Uint8Array, JwtKeyDerivationError>((resume) => {
		hkdf('sha256', secret, salt, `Generated with wunstart | ${purpose}`, 32, (err, derivedKey) => {
			if (err) return resume(Effect.fail(new JwtKeyDerivationError({cause: err})))
			resume(Effect.succeed(new Uint8Array(derivedKey)))
		})
	})
}

/**
 * Mint-path key derivation logs the sanitized cause and maps HKDF failures to a
 * weight-0 internal ops failure. Verification intentionally keeps
 * `JwtKeyDerivationError` inside `JwtHandlerError` so `jwtFailureVerdict` still
 * classifies it as `hkdf`.
 */
export const generateSaltedKey = Effect.fn('generateSaltedKey')(function* (
	secretsEntries: [keyId: string, secret: Redacted.Redacted][],
	purpose: TokenPurpose,
) {
	if (!secretsEntries[0]) return yield* Effect.die(new Error('secretEntries cannot be empty'))

	const [keyId, secret] = secretsEntries[0]
	const salt = randomBytes(32).toString('base64url')

	const key = yield* deriveHashKey({
		secret: Redacted.value(secret),
		salt,
		purpose,
	}).pipe(
		Effect.tapError((error) => logTokenMintFailureCause('hkdf', error.cause)),
		Effect.mapError(() => tokenMintFailure('hkdf')),
	)

	return {keyId, salt, key}
})

/**
 * The token's JWT `kid` header names a key id absent from the current secret
 * map. A genuine rotated-out token and a forged header are indistinguishable,
 * so callers treat this as a rotation state; the verifier cannot choose a key
 * to test. The request caps bound repeated attempts.
 */
export class UnknownKeyIdError extends Schema.TaggedError<
	UnknownKeyIdError,
	{readonly brand: unique symbol}
>()('UnknownKeyIdError', {keyId: Schema.String}) {}

/**
 * Generates the decryption key by using the provided `kid` and `s` headers of a given JWT.
 * The `s` header is a custom one used for managing a unique salt per token.
 * Looks up the corresponding secret from the given secretsMap and uses HKDF to derive the key.
 *
 * This function is passed to `jwtDecrypt` and `jwtVerify` from `jose` directly - it MUST return a promise, not an effect
 */
export function getKeyFromSecretsMap(
	secretsMap: Map<string, Redacted.Redacted>,
	purpose: TokenPurpose,
) {
	return function getKey({
		kid: keyId,
		s,
	}: JWTHeaderParameters & {
		s?: string
	}) {
		if (!keyId) throw new Error('`kid` claim is missing in the header parameters')

		if (!s) throw new Error('`s` claim is missing in the header parameters')

		const secret = secretsMap.get(keyId)

		if (!secret) throw new UnknownKeyIdError({keyId})

		return Effect.runPromise(deriveHashKey({secret: Redacted.value(secret), salt: s, purpose}))
	}
}

/** Tagged Error for capturing if `jose` functions throw while reading or unpacking tokens */
export class JwtHandlerError extends Schema.TaggedError<
	JwtHandlerError,
	{readonly brand: unique symbol}
>()('JwtHandlerError', {
	operation: Schema.Literals(JWT_HANDLER_OPERATIONS),
	cause: Schema.Defect(),
}) {}

/** Determine if passed JwtHandlerError is a JwtKeyDerivationError */
export const isJwtKeyDerivationError = (error: JwtHandlerError) =>
	Schema.is(JwtKeyDerivationError)(error.cause)

/** Determine if passed JwtHandlerError is an unknown-key-id header failure */
export const isUnknownKeyIdError = (error: JwtHandlerError) =>
	Schema.is(UnknownKeyIdError)(error.cause)

/**
 * True when jose rejected an otherwise authenticated token only because its
 * `exp` claim had passed. The signature or decryption held, so the caller
 * presented a genuine credential past its lifetime — the ordinary end of a
 * Session, not a failed credential presentation.
 */
export const isJwtExpiredError = (error: JwtHandlerError) =>
	error.cause instanceof errors.JWTExpired

/**
 * Ordered classification; `hkdf` is infrastructure, not a token verdict.
 * This is a classification input, not an activity `failureCause`.
 */
export type JwtFailureVerdict = 'expired' | 'invalid' | 'unknown-key-id' | 'hkdf'

/** Classify a `JwtHandlerError` by precedence; `hkdf` is infrastructure, not a token verdict. */
export const jwtFailureVerdict = (error: JwtHandlerError): JwtFailureVerdict => {
	if (isJwtKeyDerivationError(error)) return 'hkdf'

	if (isJwtExpiredError(error)) return 'expired'

	if (isUnknownKeyIdError(error)) return 'unknown-key-id'

	return 'invalid'
}

/** Cause and allowance for one token verdict. Weight is derived by `createOpsFailure`. */
export type TokenFailurePolicy = {
	readonly failureCause: string
	readonly rateAllowance: number
}

/**
 * Ops failure for HKDF infra errors. Weight 0 so it never feeds ban thresholds.
 *
 * Uses generic `opsFailure` (not `createOpsFailure`) because no caller discriminates
 * by type; the contract's dedicated classes exist for the boundaries that classify
 * (`verify-auth`, `runOp`), and this is intentionally erased to `INTERNAL_ERROR`.
 */
export const hkdfFailure = (error: JwtHandlerError) => tokenInfrastructureFailure(error.operation)
