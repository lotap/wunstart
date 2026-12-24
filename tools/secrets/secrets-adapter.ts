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

import {Result, Schema} from 'effect'

import {fail} from '../helpers/output.ts'
import {ROOT} from '../helpers/paths.ts'
import type {ManagedSecretEnvName} from './managed.ts'

export const SECRETS_ADAPTER_CONFIG = '.secrets-adapter.json'
const CONFIG_PATH = join(ROOT, SECRETS_ADAPTER_CONFIG)
const MAX_ADAPTER_ERROR_CHARS = 2000

const SecretsAdapterConfigSchema = Schema.Struct({
	command: Schema.NonEmptyArray(Schema.NonEmptyString),
})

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

	const decoded = Schema.decodeUnknownResult(SecretsAdapterConfigSchema)(parsed)

	if (Result.isFailure(decoded)) {
		fail(
			`${SECRETS_ADAPTER_CONFIG} must be a JSON object with a non-empty "command" array of non-empty strings`,
			'example: {"command": ["node", "scripts/write-provider-secrets.mjs"]}',
		)
	}

	return {command: decoded.success.command}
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
