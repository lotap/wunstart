// Production token-secret key rings: one versioned JSON ring per purpose.
// Fresh generation writes `current` only; `--rotate` moves current into
// `previous` and adds a new current; `--retire` removes an old kid from every
// ring. Writes a gitignored file with mode 600 and prints the path plus
// follow-up commands; never prints secret values. Format and rotation rules:
// .agents/skills/wunshot/references/auth.md § Token secrets.

import {spawnSync} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {chmodSync, existsSync, readFileSync, writeFileSync} from 'node:fs'
import {dirname, isAbsolute, relative, resolve} from 'node:path'
import process from 'node:process'
import {parseArgs} from 'node:util'

import {fail} from '../helpers/output.ts'
import {envKeyOf, loadEnvFile} from '../helpers/required-env.ts'
import {
	MAX_TOKEN_KEY_ID_BYTES,
	parseTokenSecretRing,
	retireTokenSecretRing,
	rotateTokenSecretRing,
	serializeTokenSecretRing,
	serializedKeyIdBytes,
	TOKEN_SECRET_ENV_NAMES,
	TOKEN_SECRETS_VERSION,
	type TokenSecretEnvName,
	type TokenSecretRing,
} from '../helpers/token-secrets.ts'

const {values} = parseArgs({
	options: {
		kid: {type: 'string'},
		out: {type: 'string'},
		force: {type: 'boolean', default: false},
		rotate: {type: 'boolean', default: false},
		retire: {type: 'string'},
	},
})

const out = values.out
const force = values.force
const rotate = values.rotate
const retireKid = values.retire

if (out === undefined || out === '') {
	fail('--out is required', 'pass a gitignored path, e.g. --out .env.production.local')
}

if (rotate && retireKid !== undefined) {
	fail(
		'--rotate and --retire cannot be combined',
		'rotate first, deploy, then retire old key ids later',
	)
}

if (force && (rotate || retireKid !== undefined)) {
	fail('--force applies only to fresh generation', 'omit --force when rotating or retiring')
}

if (retireKid !== undefined && values.kid !== undefined) {
	fail('--kid applies only when generating or rotating', 'omit --kid when retiring a key id')
}

if (retireKid === '') {
	fail('--retire requires a key id', 'pass e.g. --retire v1')
}

const path = resolve(out)
const relativePath = relative(process.cwd(), path)

if (relativePath.startsWith('..') || isAbsolute(relativePath)) {
	fail(`${path} is outside the repository`, 'write the deploy secret file inside the checkout')
}

if (!existsSync(dirname(path))) {
	fail(`parent directory for ${path} does not exist`, 'create the directory, then retry')
}

const existing = existsSync(path)

if (!rotate && retireKid === undefined && existing && !force) {
	fail(`${path} already exists`, 'pass --force to replace it, or --rotate to stage a key rotation')
}

if ((rotate || retireKid !== undefined) && !existing) {
	fail(
		`${path} does not exist`,
		'generate key rings first with: bun run generate-secrets --out .env.production.local',
	)
}

const ignored = spawnSync('git', ['check-ignore', '-q', '--', relativePath], {
	cwd: process.cwd(),
	stdio: 'ignore',
})

if (ignored.status !== 0) {
	fail(
		`${path} is not gitignored`,
		'choose a gitignored path such as .env.production.local — never write secrets into a tracked file',
	)
}

if (rotate) {
	const rings = readRings(path)
	const kid = values.kid ?? randomKeyId()
	validateKid(kid)

	const nextRings = new Map<TokenSecretEnvName, TokenSecretRing>()

	for (const [name, ring] of rings) {
		const updated = rotateTokenSecretRing(ring, {kid, secret: randomSecret()})

		if (!updated.ok) {
			fail(
				`${name} ${updated.message}`,
				'pass a fresh --kid that is not already present in the ring',
			)
		}

		nextRings.set(name, updated.ring)
	}

	writeRings(path, readFileSync(path, 'utf8'), nextRings)

	console.log(
		[
			`Rotated 4 token key rings in ${path} (mode 600); new current key id ${kid}.`,
			'Previous entries stay until their tokens expire; retire them explicitly with:',
			`  bun run generate-secrets --retire <kid> --out ${relativePath}`,
			'Source the file in the deploy shell, then deploy:',
			`  set -a; . ${relativePath}; set +a`,
			'  bun run alchemy deploy --stage prod',
		].join('\n'),
	)
} else if (retireKid !== undefined) {
	const rings = readRings(path)
	const nextRings = new Map<TokenSecretEnvName, TokenSecretRing>()
	let retiredFrom = 0

	for (const [name, ring] of rings) {
		if (ring.current.kid === retireKid) {
			fail(
				`${name} cannot retire the current key id ${retireKid}`,
				'rotate to a new current key id first, then retire the old one',
			)
		}

		if (!ring.previous.some((entry) => entry.kid === retireKid)) {
			nextRings.set(name, ring)
			continue
		}

		const updated = retireTokenSecretRing(ring, retireKid)

		if (!updated.ok) {
			fail(`${name} ${updated.message}`, 'retire a key id that is present only in previous')
		}

		nextRings.set(name, updated.ring)
		retiredFrom += 1
	}

	if (retiredFrom === 0) {
		fail(`no ring has previous key id ${retireKid}`, 'retire a key id that is present in previous')
	}

	writeRings(path, readFileSync(path, 'utf8'), nextRings)

	console.log(
		[
			`Retired key id ${retireKid} from ${retiredFrom} of 4 token key rings in ${path} (mode 600).`,
			'Source the file in the deploy shell, then deploy:',
			`  set -a; . ${relativePath}; set +a`,
			'  bun run alchemy deploy --stage prod',
		].join('\n'),
	)
} else {
	const kid = values.kid ?? randomKeyId()
	validateKid(kid)

	const lines = [
		'# Generated by `bun run generate-secrets`. Do not commit.',
		...TOKEN_SECRET_ENV_NAMES.map(
			(name) =>
				`${name}='${serializeTokenSecretRing({
					version: TOKEN_SECRETS_VERSION,
					current: {kid, secret: randomSecret()},
					previous: [],
				})}'`,
		),
	]

	// writeFileSync applies `mode` only when it creates the file; narrow an
	// existing file before the secrets land in it.
	if (existing) {
		chmodSync(path, 0o600)
	}

	writeFileSync(path, `${lines.join('\n')}\n`, {mode: 0o600})

	chmodSync(path, 0o600)

	console.log(
		[
			`Wrote 4 token key rings to ${path} (mode 600).`,
			'Source them in the deploy shell, then deploy:',
			`  set -a; . ${relativePath}; set +a`,
			'  bun run alchemy deploy --stage prod',
		].join('\n'),
	)

	console.error(
		'One ring per token purpose, environment, and database — never reuse a ring, and never commit this file.',
	)
}

/** Validate an operator label or generated key id for env-file delivery. */
function validateKid(kid: string): void {
	if (kid === '' || hasUnsafeKidChar(kid)) {
		fail(
			'--kid must be non-empty and contain no whitespace, control characters, or single quotes',
			'pass e.g. --kid v2',
		)
	}

	const keyIdBytes = serializedKeyIdBytes(kid)

	if (keyIdBytes > MAX_TOKEN_KEY_ID_BYTES) {
		fail(
			`--kid serializes to ${keyIdBytes} bytes in the JWT header; the maximum is ${MAX_TOKEN_KEY_ID_BYTES}`,
			'pass a shorter key id, e.g. --kid v2',
		)
	}
}

function hasUnsafeKidChar(kid: string): boolean {
	for (const char of kid) {
		const code = char.codePointAt(0) ?? 0

		if (char === "'" || /\s/.test(char) || code < 0x20 || (code >= 0x7f && code <= 0x9f)) {
			return true
		}
	}

	return false
}

/** Fresh readable label per generation/rotation so a kid is never reused by accident. */
function randomKeyId(): string {
	const date = new Date().toISOString().slice(0, 10).replaceAll('-', '')

	return `${date}-${randomBytes(4).toString('hex')}`
}

function readRings(filePath: string): Map<TokenSecretEnvName, TokenSecretRing> {
	const vars = loadEnvFile(filePath)
	const rings = new Map<TokenSecretEnvName, TokenSecretRing>()

	for (const name of TOKEN_SECRET_ENV_NAMES) {
		const value = vars.get(name)

		if (value === undefined) {
			fail(`${filePath} is missing ${name}`, 'generate all four rings first with --out')
		}

		const parsed = parseTokenSecretRing(value)

		if (!parsed.ok) {
			fail(`${name} ${parsed.message}`, `fix ${filePath} or regenerate the token key rings`)
		}

		rings.set(name, parsed.ring)
	}

	return rings
}

/** Replace only token-ring lines, preserving comments, formatting, and other secrets. */
function writeRings(
	filePath: string,
	original: string,
	rings: ReadonlyMap<TokenSecretEnvName, TokenSecretRing>,
): void {
	const replaced = new Set<TokenSecretEnvName>()

	const lines = original.split('\n').map((line) => {
		const key = envKeyOf(line)

		if (key === null || !isTokenSecretEnvName(key)) return line

		const ring = rings.get(key)

		if (ring === undefined) return line

		replaced.add(key)

		return `${key}='${serializeTokenSecretRing(ring)}'`
	})

	const missing = TOKEN_SECRET_ENV_NAMES.filter((name) => !replaced.has(name))

	if (missing.length > 0) {
		fail(`${filePath} is missing ${missing.join(', ')}`, 'fix the generated file, then retry')
	}

	// writeFileSync applies `mode` only when it creates the file; the file
	// already exists here, so narrow it before the rewrite lands.
	chmodSync(filePath, 0o600)
	writeFileSync(filePath, lines.join('\n'), {mode: 0o600})
	chmodSync(filePath, 0o600)
}

function isTokenSecretEnvName(value: string): value is TokenSecretEnvName {
	return TOKEN_SECRET_ENV_NAMES.some((name) => name === value)
}

function randomSecret(): string {
	return randomBytes(32).toString('base64url')
}
