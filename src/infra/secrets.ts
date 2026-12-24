import {Buffer} from 'node:buffer'
import {existsSync, readFileSync} from 'node:fs'
import {join} from 'node:path'

import {Config, Effect, Redacted} from 'effect'

import {parseTokenSecretRing, tokenSecretEntries} from '#/lib/token-secrets.ts'

/**
 * Deploy-time secret checks. These never run in app code: `.env.development`
 * intentionally shares dummy token key rings and a dummy hasher shard secret
 * so local tokens and shard names stay stable, and only a deployed stage needs
 * distinct, generated, non-committed values.
 */
const TOKEN_SECRET_NAMES = [
	'ACCESS_TOKEN_SECRETS',
	'ANON_TOKEN_SECRETS',
	'REFRESH_TOKEN_SECRETS',
	'REFRESH_GRACE_TOKEN_SECRETS',
] as const

const HASHER_SHARD_SECRET_NAME = 'HASHER_SHARD_SECRET'
const COMMITTED_DEV_HASHER_SHARD_SECRET = 'dev-hasher-shard-secret-do-not-use'

type TokenSecretName = (typeof TOKEN_SECRET_NAMES)[number]

/**
 * Secrets committed to `.env.development`. The file parser below adds every
 * committed ring entry; this set keeps the guard closed if the file is missing.
 */
const COMMITTED_DEV_SECRETS = new Set([
	'access',
	'bar',
	'random-secret',
	'anon',
	'refresh',
	'grace',
	COMMITTED_DEV_HASHER_SHARD_SECRET,
])

/**
 * Matches the `randomBytes(32)` output of
 * `bun run generate-secrets --out <path>`. Length is not entropy: this only
 * rejects a short value, and only the generator guarantees randomness.
 */
const MIN_SECRET_BYTES = 32

const DEV_ENV_PATH = join(import.meta.dirname, '..', '..', '.env.development')

const fail = (message: string) => Effect.die(new Error(message))

const parseRing = (name: TokenSecretName, value: string) =>
	Effect.gen(function* () {
		const parsed = parseTokenSecretRing(value)

		if (!parsed.ok) return yield* fail(`${name} ${parsed.message}`)

		return parsed.ring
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
 * Deployed stages only: reject a missing, weak, committed-dev, or shared key
 * ring entry or hasher shard secret. Whole-string comparison is insufficient —
 * two rings can differ as JSON while sharing a key id's secret — so each entry
 * is checked by value.
 */
export const assertDistinctSecrets = Effect.gen(function* () {
	const committed = readCommittedDevEnv()
	const committedSecrets = new Set<string>(COMMITTED_DEV_SECRETS)

	for (const name of TOKEN_SECRET_NAMES) {
		const committedValue = committed.get(name)

		if (committedValue === undefined) continue

		for (const {secret} of tokenSecretEntries(yield* parseRing(name, committedValue))) {
			committedSecrets.add(secret)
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

		const ring = yield* parseRing(name, value)

		for (const {kid, secret} of tokenSecretEntries(ring)) {
			if (committedSecrets.has(secret)) {
				return yield* fail(`${name} key id ${kid} reuses a committed dev secret`)
			}

			if (Buffer.byteLength(secret, 'utf8') < MIN_SECRET_BYTES) {
				return yield* fail(
					`${name} key id ${kid} carries fewer than ${MIN_SECRET_BYTES} bytes; generate values with bun run generate-secrets --out .env.production.local or through the active provider layer`,
				)
			}

			const owner = seen.get(secret)

			if (owner !== undefined) {
				return yield* fail(`${name} reuses a secret already set in ${owner}`)
			}

			seen.set(secret, name)
		}
	}

	const committedHasherSecret = committed.get(HASHER_SHARD_SECRET_NAME)
	const hasherSecret = Redacted.value(yield* Config.Redacted(HASHER_SHARD_SECRET_NAME))

	if (hasherSecret.trim() === '') {
		return yield* fail(`${HASHER_SHARD_SECRET_NAME} must not be empty`)
	}

	if (committedHasherSecret !== undefined && committedHasherSecret === hasherSecret) {
		return yield* fail(`${HASHER_SHARD_SECRET_NAME} matches the committed .env.development value`)
	}

	if (committedSecrets.has(hasherSecret)) {
		return yield* fail(`${HASHER_SHARD_SECRET_NAME} reuses a committed dev secret`)
	}

	if (Buffer.byteLength(hasherSecret, 'utf8') < MIN_SECRET_BYTES) {
		return yield* fail(
			`${HASHER_SHARD_SECRET_NAME} carries fewer than ${MIN_SECRET_BYTES} bytes; generate values with bun run generate-secrets --out .env.production.local or through the active provider layer`,
		)
	}

	const owner = seen.get(hasherSecret)

	if (owner !== undefined) {
		return yield* fail(`${HASHER_SHARD_SECRET_NAME} reuses a secret already set in ${owner}`)
	}
})
