/* oxlint-disable anti-slop/no-unknown-parameters -- JSON.parse returns untyped data; this parser is the decode boundary */
/* oxlint-disable anti-slop/no-runtime-typeof -- untyped JSON is narrowed at this parser boundary */
/* oxlint-disable anti-slop/no-unsafe-dictionary-type -- parsed JSON is an untyped dictionary until this parser validates it */

/**
 * Tools-side mirror of `src/lib/token-secrets.ts` plus pure ring updates for
 * the generator. Tools cannot import from `src/`, so the parser and key-id cap
 * are duplicated here; keep shape, rules, and messages in sync.
 *
 * Dependency-free (builtins only) so setup phases and the generator can use
 * it before dependencies exist. File delivery stays in
 * `tools/pkg-scripts/generate-secrets.ts`; a future secret-manager adapter can
 * call these pure helpers without touching files.
 */

export const TOKEN_SECRETS_VERSION = 1

/**
 * Mirrors `MAX_TOKEN_KEY_ID_BYTES` in `src/lib/token-secrets.ts`; tools cannot
 * import from `src/`.
 */
export const MAX_TOKEN_KEY_ID_BYTES = 128

/** The four token purposes, each with its own key ring env binding. */
export const TOKEN_SECRET_ENV_NAMES = [
	'ACCESS_TOKEN_SECRETS',
	'ANON_TOKEN_SECRETS',
	'REFRESH_TOKEN_SECRETS',
	'REFRESH_GRACE_TOKEN_SECRETS',
] as const

export type TokenSecretEnvName = (typeof TOKEN_SECRET_ENV_NAMES)[number]

const textEncoder = new TextEncoder()

/** Mirrors `serializedKeyIdBytes` in `src/lib/token-secrets.ts`. */
export const serializedKeyIdBytes = (kid: string) =>
	textEncoder.encode(JSON.stringify(kid)).length - 2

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

/** Mirrors `parseTokenSecretRing`: errors never echo a secret value. */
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

/** Compact one-line JSON for env injection and secret-manager storage. */
export const serializeTokenSecretRing = (ring: TokenSecretRing): string =>
	JSON.stringify({
		version: ring.version,
		current: {kid: ring.current.kid, secret: ring.current.secret},
		previous: ring.previous.map(({kid, secret}) => ({kid, secret})),
	})

export type TokenSecretRingUpdate =
	| {readonly ok: true; readonly ring: TokenSecretRing}
	| {readonly ok: false; readonly message: string}

/**
 * Promote `next` to `current` and move the prior current into `previous`.
 * Existing previous entries are preserved; retiring them is an explicit later
 * step after their tokens expire.
 */
export function rotateTokenSecretRing(
	ring: TokenSecretRing,
	next: TokenSecretEntry,
): TokenSecretRingUpdate {
	const parsed = parseEntry(next, 'new current')

	if (!parsed.ok) return {ok: false, message: parsed.message}

	const existing = [ring.current, ...ring.previous]

	if (existing.some((entry) => entry.kid === next.kid)) {
		return {ok: false, message: `new current.kid ${next.kid} must be unique across the ring`}
	}

	return {
		ok: true,
		ring: {
			version: TOKEN_SECRETS_VERSION,
			current: parsed.entry,
			previous: [ring.current, ...ring.previous],
		},
	}
}

/** Remove a retired key id from `previous`; `current` cannot be retired. */
export function retireTokenSecretRing(ring: TokenSecretRing, kid: string): TokenSecretRingUpdate {
	if (kid.trim() === '') return {ok: false, message: 'retired key id must be non-empty'}

	if (ring.current.kid === kid) {
		return {
			ok: false,
			message: 'cannot retire the current key id; rotate to a new current key id first',
		}
	}

	const previous = ring.previous.filter((entry) => entry.kid !== kid)

	if (previous.length === ring.previous.length) {
		return {ok: false, message: `key id ${kid} is not in previous`}
	}

	return {
		ok: true,
		ring: {version: TOKEN_SECRETS_VERSION, current: ring.current, previous},
	}
}
