/* oxlint-disable anti-slop/no-runtime-typeof -- JSON.parse is the Varlock template decode boundary */
// Varlock CLI boundary for the secrets program. The generator asks Varlock to
// decrypt/encrypt local values and resolve active provider layers instead of
// reimplementing provider auth or local cryptography.

import {spawnSync} from 'node:child_process'
import {existsSync, readFileSync} from 'node:fs'
import {join} from 'node:path'
import process from 'node:process'

import {fail} from '../helpers/output.ts'
import {ROOT} from '../helpers/paths.ts'
import {envKeyOf} from '../helpers/required-env.ts'
import {
	MANAGED_SECRET_ENV_NAMES,
	isManagedSecretEnvName,
	type ManagedSecretEnvName,
} from './managed.ts'

export const VARLOCK_CLI = join(ROOT, 'node_modules', 'varlock', 'bin', 'cli.js')
export const SCHEMA_PATH = join(ROOT, '.env.schema')
export const PROVIDER_LAYER = '.env.provider'
export const LOCAL_LAYER = '.env.production.local'
export const BASE_LAYER = '.env.production'
export const PROVIDER_LAYER_PATH = join(ROOT, PROVIDER_LAYER)
export const LOCAL_LAYER_PATH = join(ROOT, LOCAL_LAYER)

export function requireVarlockCli(): void {
	if (existsSync(VARLOCK_CLI)) return

	fail(
		'varlock CLI is missing (node_modules/varlock/bin/cli.js)',
		'run this checkout’s install-deps script with the package manager you use',
	)
}

function cleanVarlockEnv(extraBlockedKeys: ReadonlyArray<string> = []) {
	const blockedKeys = new Set<string>([
		...MANAGED_SECRET_ENV_NAMES,
		'__VARLOCK_ENV',
		...extraBlockedKeys,
	])

	const env = {
		...process.env,
		VARLOCK_TELEMETRY_DISABLED: '1',
		DO_NOT_TRACK: '1',
	}

	// The file or provider is the source being read or written, never an exported managed value.
	return Object.fromEntries(Object.entries(env).filter(([key]) => !blockedKeys.has(key)))
}

function spawnVarlock(
	args: ReadonlyArray<string>,
	input?: string,
	failureHint = 'check the deploy schema and secret source, then retry',
	extraBlockedKeys: ReadonlyArray<string> = [],
): string {
	const runtimeArgs = 'bun' in process.versions ? ['--no-env-file'] : []

	const result = spawnSync(process.execPath, [...runtimeArgs, VARLOCK_CLI, ...args], {
		cwd: process.cwd(),
		env: cleanVarlockEnv(extraBlockedKeys),
		encoding: 'utf8',
		input,
	})

	if (result.error !== undefined) {
		fail(`varlock ${args[0] ?? ''} failed`, result.error.message)
	}

	if (result.status !== 0) {
		const detail = result.stderr.trim()
		fail(`varlock ${args[0] ?? ''} failed${detail === '' ? '' : `: ${detail}`}`, failureHint)
	}

	return result.stdout
}

const DEPLOY_LAYERS = [BASE_LAYER, LOCAL_LAYER, PROVIDER_LAYER] as const

export function activeDeployLayerPaths(): Array<string> {
	const paths: Array<string> = []

	for (const layer of DEPLOY_LAYERS) {
		const candidate = join(ROOT, layer)

		if (existsSync(candidate)) paths.push(candidate)
	}

	return paths
}

export function activeLayerPaths(): Array<string> {
	return [SCHEMA_PATH, ...activeDeployLayerPaths()]
}

export function assertProviderLayerDefinesManagedSecrets(): void {
	const defined = new Set<string>()

	for (const line of readFileSync(PROVIDER_LAYER_PATH, 'utf8').split(/\r?\n/)) {
		if (line.trimStart().startsWith('#')) continue

		const key = envKeyOf(line)

		if (key === null || !isManagedSecretEnvName(key)) continue

		const assignment = /^\s*(?:export\s+)?[\w.-]+\s*=\s*(.*)$/.exec(line)
		const value = (assignment?.[1] ?? '').trim()

		if (value === '' || value.startsWith('#')) {
			fail(
				`${PROVIDER_LAYER} ${key} must be assigned a value`,
				`map ${key} to the provider the adapter writes in ${PROVIDER_LAYER}`,
			)
		}

		defined.add(key)
	}

	const missing = MANAGED_SECRET_ENV_NAMES.filter((name) => !defined.has(name))

	if (missing.length > 0) {
		fail(
			`${PROVIDER_LAYER} does not define ${missing.join(', ')}`,
			`map all managed secrets in ${PROVIDER_LAYER}, or remove it to keep using ${LOCAL_LAYER}`,
		)
	}
}

/** Verify Varlock resolves each written key back to the value the adapter received. */
export function assertProviderValuesMatch(values: ReadonlyMap<ManagedSecretEnvName, string>): void {
	const names = [...values.keys()]

	if (names.length === 0) return

	const resolved = readManagedValues(activeLayerPaths(), PROVIDER_LAYER, names, {
		skipCache: true,
		failureHint: `the adapter write completed; check that ${PROVIDER_LAYER} maps those keys to the same provider and that the provider can resolve them, then retry`,
	})

	const mismatched = names.filter((name) => resolved.get(name) !== values.get(name))

	if (mismatched.length === 0) return

	fail(
		`${PROVIDER_LAYER} did not resolve the values just written to the provider for ${mismatched.join(', ')}`,
		`the adapter write completed; check that ${PROVIDER_LAYER} maps those keys to the same provider, then retry`,
	)
}

type ReadValuesOptions = {
	skipCache?: boolean
	failureHint?: string
	blockEnvKeys?: ReadonlyArray<string>
}

export function readResolvedValues<T extends string>(
	paths: ReadonlyArray<string>,
	sourceLabel: string,
	names: ReadonlyArray<T>,
	options: ReadValuesOptions = {},
): Map<T, string> {
	if (names.length === 0) return new Map()

	// JSON escaping handles multiline values and embedded quotes without a
	// delimiter that a plain newline-separated template could collide with.
	const template = `[${names.map((name) => `"{{${name}}}"`).join(',')}]`
	const args = ['printenv']

	if (options.skipCache === true) args.push('--skip-cache')

	for (const candidate of paths) args.push('--path', candidate)
	args.push('--template', template, '--escape', 'json')
	const stdout = spawnVarlock(args, undefined, options.failureHint, options.blockEnvKeys)
	let parsed: unknown

	try {
		parsed = JSON.parse(stdout)
	} catch {
		fail(
			`could not read values from ${sourceLabel}`,
			'check the deploy schema and secret source, then retry',
		)
	}

	if (!Array.isArray(parsed) || parsed.length !== names.length) {
		fail(
			`could not read values from ${sourceLabel}`,
			'check the deploy schema and secret source, then retry',
		)
	}

	const result = new Map<T, string>()

	for (const [index, name] of names.entries()) {
		const value: unknown = parsed[index]

		if (typeof value !== 'string') {
			fail(
				`could not read values from ${sourceLabel}`,
				'check the deploy schema and secret source, then retry',
			)
		}

		result.set(name, value)
	}

	return result
}

export function readManagedValues(
	paths: ReadonlyArray<string>,
	sourceLabel: string,
	names: ReadonlyArray<ManagedSecretEnvName> = MANAGED_SECRET_ENV_NAMES,
	options: ReadValuesOptions = {},
): Map<ManagedSecretEnvName, string> {
	return readResolvedValues(paths, sourceLabel, names, options)
}

export function encryptVarlockValue(name: string, value: string): string {
	// Varlock's stdin mode strips one trailing CRLF/LF. Append a sacrificial line
	// ending so values that intentionally end in a newline round-trip unchanged.
	const stdinValue = value.endsWith('\r') ? `${value}\r\n` : `${value}\n`
	const output = spawnVarlock(['encrypt', '--key', name], stdinValue).trimEnd()
	const expectedPrefix = `${name}=varlock("local:`

	if (!output.startsWith(expectedPrefix) || !output.endsWith('")')) {
		fail(
			`varlock encrypt did not return a local value for ${name}`,
			'check the Varlock version, then retry',
		)
	}

	return output
}
