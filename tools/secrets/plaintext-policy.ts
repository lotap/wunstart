// Deploy env policy: values marked @sensitive in .env.schema cannot appear as
// static literals in production env layers. Local encryption, provider
// resolvers, and Varlock references are expressions; env files load them
// without holding the plaintext secret. Dev files (.env.development and
// .env.local) stay outside this check.

import {existsSync, readFileSync} from 'node:fs'
import {relative} from 'node:path'

import {fail} from '../helpers/output.ts'
import {ROOT} from '../helpers/paths.ts'
import {envKeyOf} from '../helpers/required-env.ts'
import {activeDeployLayerPaths, LOCAL_LAYER, SCHEMA_PATH} from './varlock.ts'

export function schemaSensitiveEnvNames(): Set<string> {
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

export function isEncryptedSecretLine(line: string): boolean {
	return /^\s*(?:export\s+)?[\w.-]+\s*=\s*varlock\(\s*["']local:/.test(line)
}

function hasVarlockReference(raw: string): boolean {
	if (raw.startsWith("'")) return false

	return /\$(?:\{|\(|[A-Za-z_])/.test(raw)
}

export function isStaticLiteralLine(line: string): boolean {
	const assignment = /^\s*(?:export\s+)?[\w.-]+\s*(?:=\s*?|:\s+)(.*)$/.exec(line)

	if (assignment === null) return false

	const raw = (assignment[1] ?? '').trim()

	if (raw === '' || raw === '""' || raw === "''" || raw.startsWith('#')) return false

	if (hasVarlockReference(raw)) return false

	return !/^[A-Za-z_][\w-]*\s*\(/.test(raw)
}

export type PlaintextSensitiveAssignment = {
	readonly file: string
	readonly line: number
	readonly key: string
}

export function findPlaintextSensitiveAssignments(
	filePaths: ReadonlyArray<string>,
): Array<PlaintextSensitiveAssignment> {
	const sensitive = schemaSensitiveEnvNames()
	const findings: Array<PlaintextSensitiveAssignment> = []

	for (const filePath of filePaths) {
		if (!existsSync(filePath)) continue

		const contents = readFileSync(filePath, 'utf8')

		for (const [index, line] of contents.split(/\r?\n/).entries()) {
			const key = envKeyOf(line)

			if (key === null || !sensitive.has(key)) continue

			if (isEncryptedSecretLine(line) || !isStaticLiteralLine(line)) continue

			findings.push({file: filePath, line: index + 1, key})
		}
	}

	return findings
}

export function assertNoPlaintextDeploySecrets(
	filePaths: ReadonlyArray<string> = activeDeployLayerPaths(),
): void {
	const findings = findPlaintextSensitiveAssignments(filePaths)

	if (findings.length === 0) return

	const locations = findings.map(({file, line, key}) => `${relative(ROOT, file)}:${line} ${key}`)
	const files = [...new Set(findings.map(({file}) => relative(ROOT, file)))]

	const hint =
		files.length === 1 && files[0] === LOCAL_LAYER
			? `encrypt static values with: bunx varlock encrypt --file ${LOCAL_LAYER}`
			: 'replace them with provider resolver expressions or references, or move them to .env.production.local and encrypt them'

	fail(`plaintext sensitive values in deploy env files: ${locations.join(', ')}`, hint)
}
