import {Buffer} from 'node:buffer'
import {existsSync, readFileSync} from 'node:fs'
import {join} from 'node:path'

import {Config, Effect, Redacted} from 'effect'

import {parseTokenSecrets} from '#/lib/token-secrets.ts'

/**
 * Deploy-time token-secret checks. These never run in app code: `.env.development`
 * intentionally shares pairs so local tokens stay stable, and only a deployed
 * stage needs distinct, generated, non-committed values.
 */
const TOKEN_SECRET_NAMES = [
	'ACCESS_TOKEN_SECRETS',
	'ANON_TOKEN_SECRETS',
	'REFRESH_TOKEN_SECRETS',
	'REFRESH_GRACE_TOKEN_SECRETS',
] as const

type TokenSecretName = (typeof TOKEN_SECRET_NAMES)[number]

/**
 * Secrets committed to `.env.development`. The file parser below adds every
 * committed pair; this set keeps the guard closed if the file is missing.
 */
const COMMITTED_DEV_SECRETS = new Set([
	'access',
	'bar',
	'random-secret',
	'anon',
	'refresh',
	'grace',
])

/**
 * Matches the `randomBytes(32)` output of
 * `bun run generate-secrets --out <path>`. Length is not entropy: this only
 * rejects a short value, and only the generator guarantees randomness.
 */
const MIN_SECRET_BYTES = 32

const DEV_ENV_PATH = join(import.meta.dirname, '..', '..', '.env.development')

const fail = (message: string) => Effect.die(new Error(message))

const parsePairs = (name: TokenSecretName, value: string) =>
	Effect.gen(function* () {
		const parsed = parseTokenSecrets(value)

		if (!parsed.ok) return yield* fail(`${name} ${parsed.message}`)

		return parsed.pairs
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
	const committedSecrets = new Set<string>(COMMITTED_DEV_SECRETS)

	for (const name of TOKEN_SECRET_NAMES) {
		const committedValue = committed.get(name)

		if (committedValue === undefined) continue

		for (const pair of yield* parsePairs(name, committedValue)) {
			committedSecrets.add(pair.secret)
		}
	}

	const seen = new Map<string, TokenSecretName>()

	for (const name of TOKEN_SECRET_NAMES) {
		// A missing name fails the plan with ConfigError before the checks below.
		const value = Redacted.value(yield* Config.Redacted(name))
		const committedValue = committed.get(name)

		if (committedValue !== undefined && committedValue === value) {
			return yield* fail(`${name} matches the committed .env.development value`)
		}

		const pairs = yield* parsePairs(name, value)

		for (const pair of pairs) {
			if (committedSecrets.has(pair.secret)) {
				return yield* fail(`${name} pair ${pair.keyId} reuses a committed dev secret`)
			}

			if (Buffer.byteLength(pair.secret, 'utf8') < MIN_SECRET_BYTES) {
				return yield* fail(
					`${name} pair ${pair.keyId} carries fewer than ${MIN_SECRET_BYTES} bytes; generate values with bun run generate-secrets --out .env.production.local`,
				)
			}

			const owner = seen.get(pair.secret)

			if (owner !== undefined) {
				return yield* fail(`${name} reuses a secret already set in ${owner}`)
			}

			seen.set(pair.secret, name)
		}
	}
})
