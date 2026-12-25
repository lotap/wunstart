// Deploy env policy gate for `alchemy plan` and `deploy`: reject plaintext
// @sensitive assignments in the production env layers before Varlock resolves
// and injects them. Dev env files and ambient CI environment variables stay
// outside this check.

import {resumeHint, runEntry} from '../helpers/run-phase.ts'
import {assertNoPlaintextDeploySecrets} from '../secrets/plaintext-policy.ts'

function main(): void {
	assertNoPlaintextDeploySecrets()
}

runEntry(import.meta.url, main, resumeHint)
