/**
 * The comma-separated `kid:secret` set shared by the deploy-time guard and the
 * runtime auth layer. One parser keeps a value that passes `alchemy plan` from
 * failing on the first auth request, and both sides normalize whitespace the
 * same way.
 */
type TokenSecretPair = {readonly kid: string; readonly secret: string}

type TokenSecretParse =
	| {readonly ok: true; readonly pairs: readonly TokenSecretPair[]}
	| {readonly ok: false; readonly message: string}

/** Parse a token-secret set; every entry must be one non-empty `kid:secret` pair. */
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

		pairs.push({kid, secret})
	}

	return {ok: true, pairs}
}
