// Flag parsing and combination validation for `bun run generate-secrets`.

import {parseArgs} from 'node:util'

import {fail} from '../helpers/output.ts'

export type GenerateSecretsCli = {
	readonly out: string | undefined
	readonly kid: string | undefined
	readonly force: boolean
	readonly rotate: boolean
	readonly rotateHasher: boolean
	readonly retireKid: string | undefined
	readonly encrypt: boolean
	readonly pushProvider: boolean
}

export function parseGenerateSecretsArgs(argv: ReadonlyArray<string>): GenerateSecretsCli {
	const {values} = parseArgs({
		args: [...argv],
		options: {
			'kid': {type: 'string'},
			'out': {type: 'string'},
			'force': {type: 'boolean', default: false},
			'rotate': {type: 'boolean', default: false},
			'rotate-hasher': {type: 'boolean', default: false},
			'retire': {type: 'string'},
			'encrypt': {type: 'boolean', default: false},
			'push-provider': {type: 'boolean', default: false},
		},
	})

	const result: GenerateSecretsCli = {
		out: values.out,
		kid: values.kid,
		force: values.force,
		rotate: values.rotate,
		rotateHasher: values['rotate-hasher'],
		retireKid: values.retire,
		encrypt: values.encrypt,
		pushProvider: values['push-provider'],
	}

	validateCombinations(result)

	return result
}

function validateCombinations(cli: GenerateSecretsCli): void {
	if (
		cli.pushProvider &&
		(cli.rotate || cli.rotateHasher || cli.retireKid !== undefined || cli.encrypt || cli.force)
	) {
		fail(
			'--push-provider cannot be combined with other actions',
			'push the local values first, then rotate or retire separately',
		)
	}

	if (cli.pushProvider && cli.kid !== undefined) {
		fail('--kid applies only when generating or rotating', 'omit --kid when pushing to a provider')
	}

	if (cli.rotate && cli.retireKid !== undefined) {
		fail(
			'--rotate and --retire cannot be combined',
			'rotate first, deploy, then retire old key ids later',
		)
	}

	if (cli.rotateHasher && cli.retireKid !== undefined) {
		fail(
			'--rotate-hasher and --retire cannot be combined',
			'rotate the hasher secret separately from token key ids',
		)
	}

	if (cli.force && (cli.rotate || cli.rotateHasher || cli.retireKid !== undefined || cli.encrypt)) {
		fail(
			'--force applies only to fresh generation',
			'omit --force when rotating, retiring, or encrypting',
		)
	}

	if (cli.encrypt && (cli.rotate || cli.rotateHasher || cli.retireKid !== undefined)) {
		fail(
			'--encrypt cannot be combined with rotation flags',
			'use --encrypt alone to convert an existing plaintext file in place',
		)
	}

	if (cli.retireKid !== undefined && cli.kid !== undefined) {
		fail('--kid applies only when generating or rotating', 'omit --kid when retiring a key id')
	}

	if (cli.rotateHasher && !cli.rotate && cli.kid !== undefined) {
		fail(
			'--kid applies only to token key rings',
			'omit --kid when rotating the hasher shard secret',
		)
	}

	if (cli.retireKid === '') {
		fail('--retire requires a key id', 'pass e.g. --retire v1')
	}
}
