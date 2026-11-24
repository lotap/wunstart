import {Buffer} from 'node:buffer'
import {existsSync, readFileSync} from 'node:fs'
import {join} from 'node:path'

import {Config, Effect, Redacted} from 'effect'

/**
 * Deploy-time token-secret checks. These never run in app code: `.env.development`
 * intentionally shares pairs so local tokens stay stable, and only a deployed
 * stage needs distinct, strong, non-committed values.
 */
const TOKEN_SECRET_NAMES = [
	'ACCESS_TOKEN_SECRETS',
	'ANON_TOKEN_SECRETS',
	'REFRESH_TOKEN_SECRETS',
	'REFRESH_GRACE_TOKEN_SECRETS',
] as const

type TokenSecretName = (typeof TOKEN_SECRET_NAMES)[number]

/** Pairs committed to `.env.development`; any of them in a deployed set is a leak. */
const COMMITTED_DEV_PAIRS = new Set(['access:access', 'foo:bar', 'key-id:random-secret'])

/** Matches the `randomBytes(32)` output of `bun run generate-secrets`. */
const MIN_SECRET_BYTES = 32

const DEV_ENV_PATH = join(import.meta.dirname, '..', '..', '.env.development')

type TokenPair = {readonly raw: string; readonly kid: string; readonly secret: string}

const fail = (message: string) => Effect.die(new Error(message))

const parsePairs = (name: TokenSecretName, value: string) =>
	Effect.gen(function* () {
		const pairs: TokenPair[] = []

		for (const entry of value.split(',')) {
			const raw = entry.trim()

			if (raw === '') continue

			const separator = raw.indexOf(':')
			const kid = separator === -1 ? '' : raw.slice(0, separator).trim()
			const secret = separator === -1 ? '' : raw.slice(separator + 1)

			if (kid === '' || secret === '' || secret.includes(':')) {
				return yield* fail(`${name} contains a malformed kid:secret pair: ${raw}`)
			}

			pairs.push({raw, kid, secret})
		}

		if (pairs.length === 0) {
			return yield* fail(`${name} has no kid:secret pairs`)
		}

		return pairs
	})

/**
 * Read a committed `.env` file for comparison. The deploy shell never loads it,
 * so this parser only needs the assignment shapes that file uses.
 */
const readCommittedDevEnv = (): Map<string, string> => {
	const values = new Map<string, string>()

	if (!existsSync(DEV_ENV_PATH)) return values

	const text = readFileSync(DEV_ENV_PATH, 'utf8')

	for (const line of text.split('\n')) {
		const match = /^\s*(?:export\s+)?([\w.-]+)\s*=\s*(.*)$/.exec(line)

		if (match === null) continue

		const key = match[1]
		const raw = (match[2] ?? '').trim()
		const quote = raw.startsWith('"') ? '"' : raw.startsWith("'") ? "'" : ''
		const value = quote === '' ? raw.replace(/\s+#.*$/, '') : raw.slice(1, raw.indexOf(quote, 1))

		if (key !== undefined) values.set(key, value)
	}

	return values
}

/**
 * Deployed stages only: reject a missing, weak, committed-dev, or shared
 * `kid:secret` pair. Whole-string comparison is insufficient — two sets can
 * differ as strings while sharing a pair — so each pair is checked by value.
 */
export const assertDistinctTokenSecrets = Effect.gen(function* () {
	const committed = readCommittedDevEnv()
	const seen = new Map<string, TokenSecretName>()

	for (const name of TOKEN_SECRET_NAMES) {
		// A missing name fails the plan with ConfigError before the checks below.
		const value = Redacted.value(yield* Config.Redacted(name))
		const committedValue = committed.get(name)

		if (committedValue !== undefined && committedValue === value) {
			return yield* fail(`${name} matches the committed .env.development value`)
		}

		const committedPairs =
			committedValue === undefined ? [] : yield* parsePairs(name, committedValue)

		const committedSet = new Set(committedPairs.map((pair) => pair.raw))
		const pairs = yield* parsePairs(name, value)

		for (const pair of pairs) {
			if (COMMITTED_DEV_PAIRS.has(pair.raw) || committedSet.has(pair.raw)) {
				return yield* fail(`${name} reuses the committed dev pair ${pair.kid}:…`)
			}

			if (Buffer.byteLength(pair.secret, 'utf8') < MIN_SECRET_BYTES) {
				return yield* fail(
					`${name} pair ${pair.kid} carries fewer than ${MIN_SECRET_BYTES} bytes of entropy; generate values with bun run generate-secrets`,
				)
			}

			const owner = seen.get(pair.raw)

			if (owner !== undefined) {
				return yield* fail(`${name} shares pair ${pair.kid} with ${owner}`)
			}

			seen.set(pair.raw, name)
		}
	}
})
