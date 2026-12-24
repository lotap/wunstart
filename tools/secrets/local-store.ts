// Default secret target: a gitignored file whose managed values are Varlock
// local-encrypted (`KEY=varlock("local:…")`). File I/O stays here; ring rules
// stay in operations.ts.

import {chmodSync, existsSync, readFileSync, writeFileSync} from 'node:fs'

import {fail} from '../helpers/output.ts'
import {envKeyOf, HASHER_SHARD_SECRET_ENV_NAME} from '../helpers/required-env.ts'
import {
	MANAGED_SECRET_ENV_NAMES,
	isManagedSecretEnvName,
	type ManagedSecretEnvName,
} from './managed.ts'
import {encryptVarlockValue, readResolvedValues, SCHEMA_PATH} from './varlock.ts'

function encryptSecretLines(valuesByKey: ReadonlyMap<string, string>): Map<string, string> {
	const encrypted = new Map<string, string>()

	for (const [name, value] of valuesByKey) {
		encrypted.set(name, encryptVarlockValue(name, value))
	}

	return encrypted
}

function isEncryptedSecretLine(line: string): boolean {
	return /^\s*(?:export\s+)?[\w.-]+\s*=\s*varlock\(\s*["']local:/.test(line)
}

function schemaSensitiveEnvNames(): Set<string> {
	const names = new Set<string>()
	let sensitive = false

	for (const line of readFileSync(SCHEMA_PATH, 'utf8').split('\n')) {
		const trimmed = line.trim()

		if (trimmed.startsWith('#')) {
			if (/@sensitive(?:\s|=true\b|$)/.test(trimmed)) sensitive = true
			continue
		}

		if (trimmed === '') continue

		const key = envKeyOf(line)

		if (key !== null) {
			if (sensitive) names.add(key)
			sensitive = false
		}
	}

	return names
}

function hasVarlockReference(raw: string): boolean {
	if (raw.startsWith("'")) return false

	return /\$(?:\{|\(|[A-Za-z_])/.test(raw)
}

function isStaticLiteralLine(line: string): boolean {
	const assignment = /^\s*(?:export\s+)?[\w.-]+\s*=\s*(.*)$/.exec(line)

	if (assignment === null) return false

	const raw = (assignment[1] ?? '').trim()

	if (raw === '') return false

	if (hasVarlockReference(raw)) return false

	return !/^[A-Za-z_][\w-]*\s*\(/.test(raw)
}

export function assertSingleManagedAssignments(filePath: string, original: string): void {
	const seen = new Set<ManagedSecretEnvName>()

	for (const line of original.split('\n')) {
		const key = envKeyOf(line)

		if (key === null || !isManagedSecretEnvName(key)) continue

		if (seen.has(key)) {
			fail(
				`${filePath} defines ${key} more than once`,
				'keep one assignment per managed secret, then retry',
			)
		}

		seen.add(key)
	}
}

export function plaintextSensitiveValues(filePath: string, original: string): Map<string, string> {
	const sensitive = schemaSensitiveEnvNames()
	const lines = original.split('\n')
	const counts = new Map<string, number>()
	const candidateNames = new Set<string>()

	for (const line of lines) {
		const key = envKeyOf(line)

		if (key === null || isManagedSecretEnvName(key) || !sensitive.has(key)) continue

		counts.set(key, (counts.get(key) ?? 0) + 1)
	}

	for (const line of lines) {
		const key = envKeyOf(line)

		if (key === null || isManagedSecretEnvName(key) || !sensitive.has(key)) continue

		if ((counts.get(key) ?? 0) > 1) {
			fail(
				`${filePath} defines sensitive key ${key} more than once`,
				'keep one assignment per sensitive key, then retry',
			)
		}

		if (isEncryptedSecretLine(line) || !isStaticLiteralLine(line)) continue

		candidateNames.add(key)
	}

	const extra = new Map<string, string>()

	if (candidateNames.size === 0) return extra

	const values = readResolvedValues([SCHEMA_PATH, filePath], filePath, [...candidateNames], {
		skipCache: true,
		blockEnvKeys: [...candidateNames],
	})

	for (const name of candidateNames) {
		const value = values.get(name)

		if (value !== undefined && value !== '') extra.set(name, value)
	}

	return extra
}

function writeSecretFile(filePath: string, contents: string): void {
	// writeFileSync applies `mode` only when it creates the file; narrow an
	// existing file before the secrets land in it.
	if (existsSync(filePath)) chmodSync(filePath, 0o600)
	writeFileSync(filePath, contents, {mode: 0o600})
	chmodSync(filePath, 0o600)
}

/** Replace or append all managed values, preserving unrelated lines and comments in an existing file. */
export function writeFreshSecretFile(
	filePath: string,
	values: ReadonlyMap<ManagedSecretEnvName, string>,
): void {
	const encryptedLines = encryptSecretLines(values)

	if (existsSync(filePath)) {
		const replaced = new Set<ManagedSecretEnvName>()
		const lines: Array<string> = []

		for (const line of readFileSync(filePath, 'utf8').split('\n')) {
			const key = envKeyOf(line)

			if (key === null || !isManagedSecretEnvName(key)) {
				lines.push(line)
				continue
			}

			const encryptedLine = encryptedLines.get(key)

			if (encryptedLine === undefined) {
				lines.push(line)
				continue
			}

			if (replaced.has(key)) continue

			replaced.add(key)
			lines.push(encryptedLine)
		}

		const missingLines = MANAGED_SECRET_ENV_NAMES.filter((name) => !replaced.has(name)).map(
			(name) => encryptedLines.get(name) ?? '',
		)

		if (missingLines.length > 0) {
			if (lines.at(-1) === '') lines.splice(lines.length - 1, 0, ...missingLines)
			else lines.push(...missingLines)
		}

		writeSecretFile(filePath, lines.join('\n'))

		return
	}

	const output = [
		'# Generated by `bun run generate-secrets`. Do not commit.',
		...MANAGED_SECRET_ENV_NAMES.map((name) => encryptedLines.get(name) ?? ''),
	]

	writeSecretFile(filePath, `${output.join('\n')}\n`)
}

/** Replace managed and requested sensitive secret lines, preserving comments, formatting, and other lines. */
export function writeEncryptedSecretsFile(
	filePath: string,
	original: string,
	values: ReadonlyMap<ManagedSecretEnvName, string>,
	extraValues?: ReadonlyMap<string, string>,
): void {
	assertSingleManagedAssignments(filePath, original)

	const encryptedLines = encryptSecretLines(values)

	const extraEncryptedLines =
		extraValues === undefined ? new Map<string, string>() : encryptSecretLines(extraValues)

	const originalLines = original.split('\n')

	const hasHasherLine = originalLines.some(
		(line) => envKeyOf(line) === HASHER_SHARD_SECRET_ENV_NAME,
	)

	const replaced = new Set<ManagedSecretEnvName>()

	const lines = originalLines.map((line) => {
		const key = envKeyOf(line)

		if (key === null) return line

		const extraEncryptedLine = extraEncryptedLines.get(key)

		if (extraEncryptedLine !== undefined) return extraEncryptedLine

		if (!isManagedSecretEnvName(key)) return line

		const encryptedLine = encryptedLines.get(key)

		if (encryptedLine === undefined) return line

		replaced.add(key)

		return encryptedLine
	})

	const missing = MANAGED_SECRET_ENV_NAMES.filter(
		(name) => name !== HASHER_SHARD_SECRET_ENV_NAME && !replaced.has(name),
	)

	if (missing.length > 0) {
		fail(`${filePath} is missing ${missing.join(', ')}`, 'fix the generated file, then retry')
	}

	if (!hasHasherLine) {
		const hasherLine = encryptedLines.get(HASHER_SHARD_SECRET_ENV_NAME)

		if (hasherLine === undefined) {
			fail(
				`${filePath} is missing ${HASHER_SHARD_SECRET_ENV_NAME}`,
				'fix the generated file, then retry',
			)
		}

		if (lines.at(-1) === '') lines.splice(lines.length - 1, 0, hasherLine)
		else lines.push(hasherLine)
	}

	writeSecretFile(filePath, lines.join('\n'))
}

export function allManagedLinesEncrypted(original: string): boolean {
	const managedLines = new Map<ManagedSecretEnvName, string>()

	for (const line of original.split('\n')) {
		const key = envKeyOf(line)

		if (key === null || !isManagedSecretEnvName(key)) continue

		managedLines.set(key, line)
	}

	return MANAGED_SECRET_ENV_NAMES.every((name) => {
		const line = managedLines.get(name)

		return line !== undefined && isEncryptedSecretLine(line)
	})
}
