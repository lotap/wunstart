// Pure-ish token-ring generation and mutation for the secrets generator.
// Persistence and provider writes stay in local-store.ts / secrets-adapter.ts.

import {randomBytes} from 'node:crypto'

import {fail} from '../helpers/output.ts'
import {HASHER_SHARD_SECRET_ENV_NAME} from '../helpers/required-env.ts'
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
import type {ManagedSecretEnvName} from './managed.ts'

/** Validate an operator label or generated key id for env-file delivery. */
export function validateKid(kid: string): void {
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
export function randomKeyId(): string {
	const date = new Date().toISOString().slice(0, 10).replaceAll('-', '')

	return `${date}-${randomBytes(4).toString('hex')}`
}

export function randomSecret(): string {
	return randomBytes(32).toString('base64url')
}

export function generateFreshValues(kid: string): Map<ManagedSecretEnvName, string> {
	return new Map<ManagedSecretEnvName, string>([
		...TOKEN_SECRET_ENV_NAMES.map((name): [TokenSecretEnvName, string] => [
			name,
			serializeTokenSecretRing({
				version: TOKEN_SECRETS_VERSION,
				current: {kid, secret: randomSecret()},
				previous: [],
			}),
		]),
		[HASHER_SHARD_SECRET_ENV_NAME, randomSecret()],
	])
}

export function readRings(
	values: ReadonlyMap<ManagedSecretEnvName, string>,
	sourceLabel: string,
): Map<TokenSecretEnvName, TokenSecretRing> {
	const rings = new Map<TokenSecretEnvName, TokenSecretRing>()

	for (const name of TOKEN_SECRET_ENV_NAMES) {
		const value = values.get(name)

		if (value === undefined || value === '') {
			fail(`${sourceLabel} is missing ${name}`, 'generate all four rings first with --out')
		}

		const parsed = parseTokenSecretRing(value)

		if (!parsed.ok) {
			fail(`${name} ${parsed.message}`, `fix ${sourceLabel} or regenerate the token key rings`)
		}

		rings.set(name, parsed.ring)
	}

	return rings
}

export function requireHasherSecret(
	values: ReadonlyMap<ManagedSecretEnvName, string>,
	sourceLabel: string,
): string {
	const hasher = values.get(HASHER_SHARD_SECRET_ENV_NAME)

	if (hasher === undefined || hasher === '') {
		fail(
			`${sourceLabel} is missing ${HASHER_SHARD_SECRET_ENV_NAME}`,
			'add it with: bun run generate-secrets --rotate-hasher --out <path>',
		)
	}

	return hasher
}

export function serializeSecretValues(
	rings: ReadonlyMap<TokenSecretEnvName, TokenSecretRing>,
	hasherSecret: string,
): Map<ManagedSecretEnvName, string> {
	const valuesByKey = new Map<ManagedSecretEnvName, string>()

	for (const name of TOKEN_SECRET_ENV_NAMES) {
		const ring = rings.get(name)

		if (ring === undefined) {
			fail(`missing ${name}`, 'generate all four rings first with --out')
		}

		valuesByKey.set(name, serializeTokenSecretRing(ring))
	}

	valuesByKey.set(HASHER_SHARD_SECRET_ENV_NAME, hasherSecret)

	return valuesByKey
}

export function changedSecretValues(
	current: ReadonlyMap<ManagedSecretEnvName, string>,
	next: ReadonlyMap<ManagedSecretEnvName, string>,
): Map<ManagedSecretEnvName, string> {
	const changed = new Map<ManagedSecretEnvName, string>()

	for (const [name, value] of next) {
		if (current.get(name) !== value) changed.set(name, value)
	}

	return changed
}

export function rotateRings(
	rings: ReadonlyMap<TokenSecretEnvName, TokenSecretRing>,
	kid: string,
): Map<TokenSecretEnvName, TokenSecretRing> {
	const nextRings = new Map<TokenSecretEnvName, TokenSecretRing>()

	for (const name of TOKEN_SECRET_ENV_NAMES) {
		const ring = rings.get(name)

		if (ring === undefined) {
			fail(`missing ${name}`, 'generate all four rings first with --out')
		}

		const updated = rotateTokenSecretRing(ring, {kid, secret: randomSecret()})

		if (!updated.ok) {
			fail(
				`${name} ${updated.message}`,
				'pass a fresh --kid that is not already present in the ring',
			)
		}

		nextRings.set(name, updated.ring)
	}

	return nextRings
}

export type RingRetirement = {
	readonly rings: Map<TokenSecretEnvName, TokenSecretRing>
	readonly retiredFrom: number
}

export function retireRings(
	rings: ReadonlyMap<TokenSecretEnvName, TokenSecretRing>,
	retireKid: string,
): RingRetirement {
	const nextRings = new Map<TokenSecretEnvName, TokenSecretRing>()
	let retiredFrom = 0

	for (const name of TOKEN_SECRET_ENV_NAMES) {
		const ring = rings.get(name)

		if (ring === undefined) {
			fail(`missing ${name}`, 'generate all four rings first with --out')
		}

		// A targeted rotation can leave the old kid current in untouched rings;
		// retire it only from rings where it is in previous.
		if (ring.current.kid === retireKid || !ring.previous.some((entry) => entry.kid === retireKid)) {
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

	return {rings: nextRings, retiredFrom}
}
