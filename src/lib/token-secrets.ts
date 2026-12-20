/* oxlint-disable anti-slop/no-unknown-parameters -- JSON.parse returns untyped data; this parser is the decode boundary */
/* oxlint-disable anti-slop/no-runtime-typeof -- untyped JSON is narrowed at this parser boundary */
/* oxlint-disable anti-slop/no-unsafe-dictionary-type -- parsed JSON is an untyped dictionary until this parser validates it */

/**
 * Versioned JSON token-secret key rings shared by the runtime auth layer and
 * deploy-time checks:
 *
 * `{"version":1,"current":{"kid":"…","secret":"…"},"previous":[…]}`.
 *
 * `current` signs new tokens; every entry verifies tokens. Keys never expire at
 * runtime — a token's lifetime is its `exp` claim or session row, not a secret
 * TTL. Remove a `previous` key id only after every token it signed has expired.
 * A deploy that changes a token payload shape must move to a new `current` key
 * id and remove the old one in the same deploy: a retired key id classifies as
 * weight-0 unknown-key-id, while an old key id left active fails the new
 * payload shape as a charged invalid token.
 *
 * Mirrored in `tools/helpers/token-secrets.ts` because tools cannot import from
 * `src/`; keep the shape, validation, and messages in sync.
 */

export const TOKEN_SECRETS_VERSION = 1

/**
 * Maximum bytes an operator-chosen key id may add to a serialized JWT/JWE
 * header as its `kid`. The header travels base64url-encoded in every token, so
 * an unbounded or multi-byte id can push the Anon cookie over the browser
 * limit; `check:cookies` exercises this maximum. Mirrored in
 * `tools/helpers/token-secrets.ts` because tools cannot import from `src/`.
 */
export const MAX_TOKEN_KEY_ID_BYTES = 128

const textEncoder = new TextEncoder()

/** UTF-8 bytes of the JSON string content a key id contributes to the JWT `kid` header. */
const serializedKeyIdBytes = (kid: string) => textEncoder.encode(JSON.stringify(kid)).length - 2

export type TokenSecretEntry = {readonly kid: string; readonly secret: string}

export type TokenSecretRing = {
	readonly version: typeof TOKEN_SECRETS_VERSION
	readonly current: TokenSecretEntry
	readonly previous: readonly TokenSecretEntry[]
}

export type TokenSecretRingParse =
	| {readonly ok: true; readonly ring: TokenSecretRing}
	| {readonly ok: false; readonly message: string}

const ROOT_KEYS = ['version', 'current', 'previous'] as const
const ENTRY_KEYS = ['kid', 'secret'] as const

const fail = (message: string): TokenSecretRingParse => ({ok: false, message})

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value)

const hasOnlyKeys = (value: Record<string, unknown>, allowed: readonly string[]) => {
	const keys = Object.keys(value)

	return keys.length === allowed.length && keys.every((key) => allowed.includes(key))
}

type EntryParse =
	| {readonly ok: true; readonly entry: TokenSecretEntry}
	| {readonly ok: false; readonly message: string}

function parseEntry(value: unknown, path: string): EntryParse {
	if (!isRecord(value)) return {ok: false, message: `${path} must be an object with kid and secret`}

	if (!hasOnlyKeys(value, ENTRY_KEYS)) {
		return {ok: false, message: `${path} must contain only kid and secret`}
	}

	const {kid, secret} = value

	if (typeof kid !== 'string' || kid.trim() === '') {
		return {ok: false, message: `${path}.kid must be a non-empty string`}
	}

	if (kid.trim() !== kid) {
		return {ok: false, message: `${path}.kid must not have surrounding whitespace`}
	}

	if (typeof secret !== 'string' || secret.trim() === '') {
		return {ok: false, message: `${path}.secret must be a non-empty string`}
	}

	if (serializedKeyIdBytes(kid) > MAX_TOKEN_KEY_ID_BYTES) {
		return {
			ok: false,
			message: `${path}.kid must be at most ${MAX_TOKEN_KEY_ID_BYTES} bytes in the JWT header`,
		}
	}

	return {ok: true, entry: {kid, secret}}
}

/**
 * Parse one token-secret key ring. Errors describe the shape only and never
 * echo a secret value.
 */
export function parseTokenSecretRing(value: string): TokenSecretRingParse {
	let raw: unknown

	try {
		raw = JSON.parse(value)
	} catch {
		return fail('must be valid JSON')
	}

	if (!isRecord(raw)) return fail('must be a JSON object')

	if (!hasOnlyKeys(raw, ROOT_KEYS)) {
		return fail('must contain only version, current, and previous')
	}

	const {version, current: rawCurrent, previous: rawPrevious} = raw

	if (version !== TOKEN_SECRETS_VERSION) {
		return fail(`version must be ${TOKEN_SECRETS_VERSION}`)
	}

	const current = parseEntry(rawCurrent, 'current')

	if (!current.ok) return fail(current.message)

	if (!Array.isArray(rawPrevious)) return fail('previous must be an array')

	const previous: Array<TokenSecretEntry> = []
	const keyIds = new Set<string>([current.entry.kid])

	for (const [index, rawEntry] of rawPrevious.entries()) {
		const parsed = parseEntry(rawEntry, `previous[${index}]`)

		if (!parsed.ok) return fail(parsed.message)

		if (keyIds.has(parsed.entry.kid)) {
			return fail(`previous[${index}].kid must be unique across the ring`)
		}

		keyIds.add(parsed.entry.kid)
		previous.push(parsed.entry)
	}

	return {
		ok: true,
		ring: {version: TOKEN_SECRETS_VERSION, current: current.entry, previous},
	}
}

/** Signing entry first (`current`), then every verification entry (`previous`). */
export const tokenSecretEntries = (ring: TokenSecretRing): ReadonlyArray<TokenSecretEntry> => [
	ring.current,
	...ring.previous,
]
