/**
 * Comma-separated `id:secret` token-secret sets shared by the runtime auth
 * layer and deploy-time checks. One parser keeps a value that passes a deploy
 * check from failing on the first auth request, and both sides normalize
 * whitespace the same way.
 */

/**
 * Maximum bytes an operator-chosen key id may add to a serialized JWT/JWE
 * header as its `kid`. The header travels base64url-encoded in every token, so
 * an unbounded or multi-byte id can push the Anon cookie over the browser
 * limit; `check:cookies` exercises this maximum. Mirrored in
 * `tools/helpers/required-env.ts` because tools cannot import from `src/`.
 */
export const MAX_TOKEN_KEY_ID_BYTES = 128

const textEncoder = new TextEncoder()

/** UTF-8 bytes of the JSON string content a key id contributes to the JWT `kid` header. */
const serializedKeyIdBytes = (keyId: string) => textEncoder.encode(JSON.stringify(keyId)).length - 2

type TokenSecretPair = {readonly keyId: string; readonly secret: string}

type TokenSecretParse =
	| {readonly ok: true; readonly pairs: readonly TokenSecretPair[]}
	| {readonly ok: false; readonly message: string}

/**
 * Parse a token-secret set; every entry must be one non-empty `id:secret` pair
 * with a key id unique within the set and at most
 * {@link MAX_TOKEN_KEY_ID_BYTES} serialized bytes.
 *
 * Token secret sets are per purpose. A deploy that changes a token payload
 * shape must roll affected purposes to a new key id and remove the old one
 * atomically: a retired-key-id token classifies as weight-0 unknown-key-id,
 * while an old key id left active fails the new payload shape as a charged
 * invalid token. Do not merely add a new key id while keeping the old one
 * active.
 */
export function parseTokenSecrets(value: string): TokenSecretParse {
	const pairs: Array<TokenSecretPair> = []
	const existingKeyIds = new Set<string>()

	for (const [index, entry] of value.split(',').entries()) {
		const parts = entry.trim().split(':')
		const keyId = (parts[0] ?? '').trim()
		const secret = (parts[1] ?? '').trim()

		if (parts.length !== 2 || keyId === '' || secret === '') {
			return {
				ok: false,
				message: `entry ${index + 1} must be an id:secret pair with exactly one colon and non-empty parts`,
			}
		}

		if (existingKeyIds.has(keyId)) {
			return {
				ok: false,
				message: `entry ${index + 1} key id must be unique within the set`,
			}
		}

		if (serializedKeyIdBytes(keyId) > MAX_TOKEN_KEY_ID_BYTES) {
			return {
				ok: false,
				message: `entry ${index + 1} key id must be at most ${MAX_TOKEN_KEY_ID_BYTES} bytes in the JWT header`,
			}
		}

		existingKeyIds.add(keyId)
		pairs.push({keyId, secret})
	}

	return {ok: true, pairs}
}
