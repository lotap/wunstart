/**
 * Comma-separated `kid:secret` token-secret sets shared by the runtime auth
 * layer and deploy-time checks. One parser keeps a value that passes a deploy
 * check from failing on the first auth request, and both sides normalize
 * whitespace the same way.
 */

/**
 * Maximum operator-chosen `kid` length. The `kid` travels base64url-encoded in
 * every JWT/JWE header, so an unbounded id can push the Anon cookie over the
 * browser limit; `check:cookies` exercises this maximum. Mirrored in
 * `tools/helpers/required-env.ts` because tools cannot import from `src/`.
 */
export const MAX_TOKEN_KID_LENGTH = 128

type TokenSecretPair = {readonly kid: string; readonly secret: string}

type TokenSecretParse =
	| {readonly ok: true; readonly pairs: readonly TokenSecretPair[]}
	| {readonly ok: false; readonly message: string}

/**
 * Parse a token-secret set; every entry must be one non-empty `kid:secret` pair.
 *
 * Token secret sets are per purpose. A deploy that changes a token payload
 * shape must roll affected purposes to a new `kid` and remove the old `kid`
 * atomically: a retired-kid token classifies as weight-0 unknown-kid, while an
 * old kid left active fails the new payload shape as a charged invalid token.
 * Do not merely add a new kid while keeping the old one active.
 */
export function parseTokenSecrets(value: string): TokenSecretParse {
	const pairs: Array<TokenSecretPair> = []

	for (const [index, entry] of value.split(',').entries()) {
		const parts = entry.trim().split(':')
		const kid = (parts[0] ?? '').trim()
		const secret = (parts[1] ?? '').trim()

		if (parts.length !== 2 || kid === '' || secret === '') {
			return {
				ok: false,
				message: `entry ${index + 1} must be a kid:secret pair with exactly one colon and non-empty parts`,
			}
		}

		if (kid.length > MAX_TOKEN_KID_LENGTH) {
			return {
				ok: false,
				message: `entry ${index + 1} token id must be at most ${MAX_TOKEN_KID_LENGTH} characters`,
			}
		}

		pairs.push({kid, secret})
	}

	return {ok: true, pairs}
}
