// Thin executable entry for the secrets program in tools/secrets/.
// Production token rings, rotation, local encryption, and optional provider
// adapter writes live in that multi-file program; package.json owns the script name.

import process from 'node:process'

import {runGenerateSecrets} from '../secrets/run.ts'

runGenerateSecrets(process.argv.slice(2))
