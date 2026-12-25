// `bun run generate-secrets` orchestration: parse the action, choose the
// active storage target (local encrypted file or provider layer), apply the
// token-ring operation, persist, and print non-secret follow-up instructions.

import {spawnSync} from 'node:child_process'
import {existsSync, readFileSync} from 'node:fs'
import {dirname, isAbsolute, relative, resolve} from 'node:path'

import {fail} from '../helpers/output.ts'
import {envKeyOf, HASHER_SHARD_SECRET_ENV_NAME} from '../helpers/required-env.ts'
import {TOKEN_SECRET_ENV_NAMES} from '../helpers/token-secrets.ts'
import {parseGenerateSecretsArgs, type GenerateSecretsCli} from './cli.ts'
import {
	allManagedLinesEncrypted,
	assertSingleManagedAssignments,
	plaintextSensitiveValues,
	writeEncryptedSecretsFile,
	writeFreshSecretFile,
} from './local-store.ts'
import type {ManagedSecretEnvName} from './managed.ts'
import {
	changedSecretValues,
	generateFreshValues,
	randomKeyId,
	randomSecret,
	readRings,
	requireHasherSecret,
	retireRings,
	rotateRings,
	serializeSecretValues,
	validateKid,
} from './operations.ts'
import {assertNoPlaintextDeploySecrets} from './plaintext-policy.ts'
import {
	loadSecretsAdapter,
	SECRETS_ADAPTER_CONFIG,
	writeProviderValues,
	type SecretsAdapter,
} from './secrets-adapter.ts'
import {
	activeLayerPaths,
	assertProviderLayerDefinesManagedSecrets,
	assertProviderValuesMatch,
	LOCAL_LAYER,
	LOCAL_LAYER_PATH,
	PROVIDER_LAYER,
	PROVIDER_LAYER_PATH,
	readManagedValues,
	requireVarlockCli,
	SCHEMA_PATH,
} from './varlock.ts'

export function runGenerateSecrets(argv: ReadonlyArray<string>): void {
	const cli = parseGenerateSecretsArgs(argv)
	const providerActive = existsSync(PROVIDER_LAYER_PATH)
	const out = cli.out ?? (providerActive ? LOCAL_LAYER : undefined)

	if (out === undefined || out === '') {
		fail('--out is required', 'pass a gitignored path, e.g. --out .env.production.local')
	}

	if (cli.pushProvider && !providerActive) {
		fail(
			'--push-provider requires .env.provider',
			'add the provider layer first, then push the local values into it',
		)
	}

	if (cli.encrypt && providerActive) {
		fail(
			`${PROVIDER_LAYER} is active, so ${LOCAL_LAYER} is not the production source`,
			'use --push-provider to move local values into the provider, then delete the local secret lines',
		)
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
	const usesLocalFile = !providerActive || cli.pushProvider

	const mutatesExisting =
		cli.rotate || cli.rotateHasher || cli.retireKid !== undefined || cli.encrypt || cli.pushProvider

	if (usesLocalFile) {
		if (!mutatesExisting && existing && !cli.force) {
			fail(
				`${path} already exists`,
				'pass --force to replace it, or --rotate to stage a key rotation',
			)
		}

		if (mutatesExisting && !existing) {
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
	}

	requireVarlockCli()

	if (providerActive) assertProviderLayerDefinesManagedSecrets()

	// `--encrypt` is the remediation path for a local file; every other action
	// refuses to run while a deploy layer holds a plaintext sensitive literal.
	if (!cli.encrypt) assertNoPlaintextDeploySecrets()

	if (cli.pushProvider) {
		pushProviderValues(path, relativePath)

		return
	}

	const providerMode = providerActive

	const providerFresh =
		providerMode && !cli.rotate && !cli.rotateHasher && cli.retireKid === undefined

	if (providerFresh && !cli.force) {
		fail(
			`${PROVIDER_LAYER} is active`,
			'use --rotate, --retire, or --rotate-hasher; pass --force to replace all provider secrets',
		)
	}

	const adapter = providerMode ? loadSecretsAdapter() : null

	if (cli.encrypt) {
		encryptExistingFile(path, relativePath)

		return
	}

	const targetDisplay = adapter === null ? path : 'the configured provider'
	const sourceLabel = adapter === null ? relativePath : PROVIDER_LAYER

	if (cli.retireKid !== undefined) {
		retireKeyId(cli.retireKid, path, adapter, targetDisplay, sourceLabel)

		return
	}

	if (cli.rotate || cli.rotateHasher) {
		rotateSecrets(cli, path, relativePath, adapter, targetDisplay, sourceLabel)

		return
	}

	const kid = cli.kid ?? randomKeyId()
	validateKid(kid)
	const freshValues = generateFreshValues(kid)

	if (adapter !== null) {
		writeProviderValuesAndVerify(adapter, freshValues, {createIfMissing: true})

		console.log(
			[
				`Wrote 4 token key rings and ${HASHER_SHARD_SECRET_ENV_NAME} to the configured provider through ${SECRETS_ADAPTER_CONFIG}.`,
				...directDeployLines(path, adapter),
			].join('\n'),
		)

		console.error(
			`One ring per token purpose, environment, and database, plus an independent ${HASHER_SHARD_SECRET_ENV_NAME} — never reuse them.`,
		)

		return
	}

	writeFreshSecretFile(path, freshValues)

	console.log(
		[
			`Wrote 4 encrypted token key rings and ${HASHER_SHARD_SECRET_ENV_NAME} to ${path} (mode 600, Varlock local encryption).`,
			...directDeployLines(path, null),
		].join('\n'),
	)

	console.error(
		`One ring per token purpose, environment, and database, plus an independent ${HASHER_SHARD_SECRET_ENV_NAME} — never reuse them, and never commit this file. The encrypted file is device-bound; use a provider layer to share it or deploy from another machine.`,
	)
}

function pushProviderValues(path: string, relativePath: string): void {
	const adapter = loadSecretsAdapter()
	const localValues = readManagedValues([SCHEMA_PATH, path], relativePath)
	const rings = readRings(localValues, relativePath)
	const hasherSecret = requireHasherSecret(localValues, relativePath)
	const nextValues = serializeSecretValues(rings, hasherSecret)

	writeProviderValuesAndVerify(adapter, nextValues, {createIfMissing: true})

	console.log(
		[
			`Pushed 4 token key rings and ${HASHER_SHARD_SECRET_ENV_NAME} from ${relativePath} to the configured provider through ${SECRETS_ADAPTER_CONFIG}.`,
			'Verify the deploy, then delete the secret lines from the local file (keep provider bootstrap values there).',
			'  bun run alchemy plan --stage prod',
		].join('\n'),
	)
}

function encryptExistingFile(path: string, relativePath: string): void {
	const original = readFileSync(path, 'utf8')

	assertSingleManagedAssignments(path, original)

	const extraValues = plaintextSensitiveValues(path, original)

	if (allManagedLinesEncrypted(original) && extraValues.size === 0) {
		console.log(`${path} is already encrypted with Varlock local encryption.`)

		return
	}

	const hasHasherLine = original
		.split('\n')
		.some((line) => envKeyOf(line) === HASHER_SHARD_SECRET_ENV_NAME)

	if (!hasHasherLine) {
		fail(
			`${path} is missing ${HASHER_SHARD_SECRET_ENV_NAME}`,
			'add it with: bun run generate-secrets --rotate-hasher --out <path>',
		)
	}

	const valuesInFile = readManagedValues([SCHEMA_PATH, path], relativePath)
	const rings = readRings(valuesInFile, relativePath)
	const hasherSecret = requireHasherSecret(valuesInFile, relativePath)
	const nextValues = serializeSecretValues(rings, hasherSecret)

	writeEncryptedSecretsFile(path, original, nextValues, extraValues)

	console.log(
		[
			`Encrypted 4 token key rings and ${HASHER_SHARD_SECRET_ENV_NAME} in ${path} (mode 600, Varlock local encryption).`,
			...directDeployLines(path, null),
		].join('\n'),
	)
}

function retireKeyId(
	retireKid: string,
	path: string,
	adapter: SecretsAdapter | null,
	targetDisplay: string,
	sourceLabel: string,
): void {
	const currentValues = readSourceValues(adapter, path, sourceLabel)
	const rings = readRings(currentValues, sourceLabel)
	const retired = retireRings(rings, retireKid)

	if (retired.retiredFrom === 0) {
		fail(`no ring has previous key id ${retireKid}`, 'retire a key id that is present in previous')
	}

	const hasherSecret = requireHasherSecret(currentValues, sourceLabel)
	const nextValues = serializeSecretValues(retired.rings, hasherSecret)

	persistUpdate(adapter, path, currentValues, nextValues)

	const localDetail = adapter === null ? ' (mode 600, Varlock local encryption)' : ''

	console.log(
		[
			`Retired key id ${retireKid} from ${retired.retiredFrom} of 4 token key rings in ${targetDisplay}${localDetail}.`,
			...directDeployLines(path, adapter),
		].join('\n'),
	)
}

function rotateSecrets(
	cli: GenerateSecretsCli,
	path: string,
	relativePath: string,
	adapter: SecretsAdapter | null,
	targetDisplay: string,
	sourceLabel: string,
): void {
	const currentValues = readSourceValues(
		adapter,
		path,
		sourceLabel,
		cli.rotateHasher ? TOKEN_SECRET_ENV_NAMES : undefined,
	)

	const rings = readRings(currentValues, sourceLabel)
	const kid = cli.rotate ? (cli.kid ?? randomKeyId()) : undefined

	if (kid !== undefined) validateKid(kid)

	const nextRings = kid === undefined ? rings : rotateRings(rings, kid)

	const hasherSecret = cli.rotateHasher
		? randomSecret()
		: requireHasherSecret(currentValues, sourceLabel)

	const nextValues = serializeSecretValues(nextRings, hasherSecret)
	const messages: Array<string> = []
	const localDetail = adapter === null ? ' (mode 600, Varlock local encryption)' : ''

	if (kid !== undefined) {
		const outFlag = adapter === null ? ` --out ${relativePath}` : ''

		messages.push(
			`Rotated 4 token key rings in ${targetDisplay}${localDetail}; new current key id ${kid}.`,
			'Previous entries stay until their tokens expire; retire them explicitly with:',
			`  bun run generate-secrets --retire <kid>${outFlag}`,
		)
	}

	if (cli.rotateHasher) {
		messages.push(`Updated ${HASHER_SHARD_SECRET_ENV_NAME} in ${targetDisplay}${localDetail}.`)
	}

	persistUpdate(adapter, path, currentValues, nextValues, {
		createIfMissing: cli.rotateHasher,
	})

	console.log([...messages, ...directDeployLines(path, adapter)].join('\n'))
}

function directDeployLines(path: string, adapter: SecretsAdapter | null): Array<string> {
	if (adapter !== null || path === LOCAL_LAYER_PATH) {
		return ['Deploy directly:', '  bun run alchemy deploy --stage prod']
	}

	return [
		`Alchemy deploy does not load ${path} automatically; move these values to ${LOCAL_LAYER} or use a provider layer.`,
	]
}

function readSourceValues(
	adapter: SecretsAdapter | null,
	path: string,
	sourceLabel: string,
	names?: ReadonlyArray<ManagedSecretEnvName>,
): Map<ManagedSecretEnvName, string> {
	const paths = adapter === null ? [SCHEMA_PATH, path] : activeLayerPaths()

	return readManagedValues(paths, sourceLabel, names, {skipCache: adapter !== null})
}

function writeProviderValuesAndVerify(
	adapter: SecretsAdapter,
	values: ReadonlyMap<ManagedSecretEnvName, string>,
	options: {createIfMissing: boolean},
): void {
	writeProviderValues(adapter, values, options)
	assertProviderValuesMatch(values)
}

function persistUpdate(
	adapter: SecretsAdapter | null,
	path: string,
	currentValues: ReadonlyMap<ManagedSecretEnvName, string>,
	nextValues: ReadonlyMap<ManagedSecretEnvName, string>,
	options: {createIfMissing?: boolean} = {},
): void {
	if (adapter === null) {
		writeEncryptedSecretsFile(path, readFileSync(path, 'utf8'), nextValues)

		return
	}

	writeProviderValuesAndVerify(adapter, changedSecretValues(currentValues, nextValues), {
		createIfMissing: options.createIfMissing ?? false,
	})
}
