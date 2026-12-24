// Production Drizzle Studio entry. The stack creates a read-only studio role
// and records its direct URL as the prod stack output `studioDatabaseUrl`;
// this reads that output through the configured Alchemy profile and passes
// DATABASE_URL only to the drizzle-kit child process.

import {delimiter, join} from 'node:path'
import process from 'node:process'

import * as Alchemist from 'alchemy/Alchemist'
import {Effect, Redacted, Result, Schema} from 'effect'

import {fail} from '../helpers/output.ts'
import {ROOT} from '../helpers/paths.ts'
import {spawnEnv, run} from '../helpers/process.ts'
import {readAppInfoFile} from '../helpers/project-files.ts'
import {resumeHint, runEntry} from '../helpers/run-phase.ts'

const PROD_STAGE = 'prod'
const DRIZZLE_BIN_DIR = join(ROOT, 'node_modules', '.bin')

const USAGE = `usage: bun run db:studio:prod [studio flags]

Reads the production stack's studioDatabaseUrl from Alchemy state and starts
Drizzle Studio with that read-only role credential in its environment only.`

const ProdOutputSchema = Schema.Struct({
	studioDatabaseUrl: Schema.Redacted(Schema.NonEmptyString),
})

async function readProdDatabaseUrl(stack: string): Promise<string> {
	const program = Effect.gen(function* () {
		const state = yield* Alchemist.State.store({
			type: 'configured',
			entrypoint: join(ROOT, 'alchemy.run.ts'),
		})

		return yield* state.getOutput({stack, stage: PROD_STAGE})
	}).pipe(
		// Standalone entry point: the scoped layer closes when this read finishes.
		// oxlint-disable-next-line effecttsgo/strict-effect-provide
		Effect.provide(Alchemist.layer()),
		Effect.scoped,
	)

	let output: unknown

	try {
		output = await Effect.runPromise(program)
	} catch (error) {
		const detail: string = error instanceof Error ? error.message : String(error)

		fail(
			`could not read production Alchemy state (${detail})`,
			'check the Alchemy profile and state store, then retry',
		)
	}

	if (output === undefined) {
		fail(
			'production stack output is missing',
			`deploy first: bun run alchemy deploy --stage ${PROD_STAGE}`,
		)
	}

	const decoded = Schema.decodeUnknownResult(ProdOutputSchema)(output)

	if (Result.isFailure(decoded)) {
		fail(
			'production stack output has no studioDatabaseUrl',
			`deploy the updated stack: bun run alchemy deploy --stage ${PROD_STAGE}`,
		)
	}

	return Redacted.value(decoded.success.studioDatabaseUrl)
}

async function main(): Promise<void> {
	const args = process.argv.slice(2)

	if (args[0] === '-h' || args[0] === '--help') {
		console.log(USAGE)

		return
	}

	const appInfo = readAppInfoFile()
	const stack: string | undefined = appInfo?.name

	if (stack === undefined || stack === '') {
		fail(
			'src/app-info.ts has no app name',
			'restore src/app-info.ts or run the app-identity script, then retry',
		)
	}

	const databaseUrl: string = await readProdDatabaseUrl(stack)
	const path: string = process.env['PATH'] ?? ''

	const env = spawnEnv({
		DATABASE_URL: databaseUrl,
		PATH: `${DRIZZLE_BIN_DIR}${delimiter}${path}`,
	})

	console.error('WARN starting Drizzle Studio against production (read-only studio-role)')

	process.exitCode = run('drizzle-kit', ['studio', ...args], {env})
}

runEntry(import.meta.url, main, resumeHint)
