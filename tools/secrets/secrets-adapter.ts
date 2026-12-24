/* oxlint-disable anti-slop/no-unknown-parameters -- JSON.parse is the adapter config decode boundary */
/* oxlint-disable anti-slop/no-runtime-typeof -- untyped JSON is narrowed at that parser boundary */
/* oxlint-disable anti-slop/no-unsafe-dictionary-type -- parsed JSON stays an untyped dictionary until validated */

// Provider-agnostic write adapter boundary. The generator never knows a
// secrets manager's API or CLI: a tracked `.secrets-adapter.json` names an
// executable, and the generator pipes a JSON write request to its stdin.
//
// Adapter contract: the command runs from the repo root with the inherited
// environment; stdin is `{createIfMissing, values}`; stdout is ignored; exit 0
// means written and nonzero stderr is surfaced on failure. Secret values
// travel only over stdin.

import {spawnSync} from 'node:child_process'
import {existsSync, readFileSync} from 'node:fs'
import {join} from 'node:path'

import {fail} from '../helpers/output.ts'
import {ROOT} from '../helpers/paths.ts'
import type {ManagedSecretEnvName} from './managed.ts'

export const SECRETS_ADAPTER_CONFIG = '.secrets-adapter.json'
const CONFIG_PATH = join(ROOT, SECRETS_ADAPTER_CONFIG)
const MAX_ADAPTER_ERROR_CHARS = 2000

export type SecretsAdapter = {
	readonly command: ReadonlyArray<string>
}

export function loadSecretsAdapter(): SecretsAdapter {
	if (!existsSync(CONFIG_PATH)) {
		fail(
			`${SECRETS_ADAPTER_CONFIG} is missing`,
			`create it with {"command": ["…"]} to write provider-backed secrets, or rotate them in your provider tooling (see /docs?panel=guide.deployment)`,
		)
	}

	let parsed: unknown

	try {
		parsed = JSON.parse(readFileSync(CONFIG_PATH, 'utf8'))
	} catch {
		fail(`${SECRETS_ADAPTER_CONFIG} is not valid JSON`, 'check the adapter config, then retry')
	}

	if (!isRecord(parsed)) {
		fail(
			`${SECRETS_ADAPTER_CONFIG} must contain a JSON object`,
			'check the adapter config, then retry',
		)
	}

	const rawCommand = parsed['command']

	if (!Array.isArray(rawCommand) || rawCommand.length === 0) {
		fail(
			`${SECRETS_ADAPTER_CONFIG} needs a non-empty "command" array`,
			'example: {"command": ["node", "scripts/write-provider-secrets.mjs"]}',
		)
	}

	const command: Array<string> = []

	for (const part of rawCommand) {
		if (typeof part !== 'string' || part === '') {
			fail(
				`${SECRETS_ADAPTER_CONFIG} "command" entries must be non-empty strings`,
				'check the adapter config, then retry',
			)
		}

		command.push(part)
	}

	return {command}
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function writeProviderValues(
	adapter: SecretsAdapter,
	valuesToWrite: ReadonlyMap<ManagedSecretEnvName, string>,
	options: {createIfMissing: boolean},
): void {
	const [executable, ...args] = adapter.command

	if (executable === undefined) {
		fail(
			`${SECRETS_ADAPTER_CONFIG} needs a command executable`,
			'check the adapter config, then retry',
		)
	}

	const payload = {
		createIfMissing: options.createIfMissing,
		values: Object.fromEntries(valuesToWrite),
	}

	const result = spawnSync(executable, args, {
		cwd: ROOT,
		encoding: 'utf8',
		input: JSON.stringify(payload),
		maxBuffer: 16 * 1024 * 1024,
	})

	if (result.error !== undefined) {
		fail('secrets adapter command could not start', result.error.message)
	}

	if (result.status !== 0) {
		const detail = result.stderr.trim().slice(0, MAX_ADAPTER_ERROR_CHARS)
		const reason = result.status === null ? 'was terminated' : `exited with status ${result.status}`

		fail(
			`secrets adapter ${reason}`,
			detail === '' ? `check the adapter command in ${SECRETS_ADAPTER_CONFIG}` : detail,
		)
	}
}
