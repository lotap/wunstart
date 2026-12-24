// Managed production secret names shared by the generator, local file store,
// and provider adapters. Token rules stay in tools/helpers/token-secrets.ts.

import {HASHER_SHARD_SECRET_ENV_NAME} from '../helpers/required-env.ts'
import {TOKEN_SECRET_ENV_NAMES, type TokenSecretEnvName} from '../helpers/token-secrets.ts'

export type ManagedSecretEnvName = TokenSecretEnvName | typeof HASHER_SHARD_SECRET_ENV_NAME

export const MANAGED_SECRET_ENV_NAMES: ReadonlyArray<ManagedSecretEnvName> = [
	...TOKEN_SECRET_ENV_NAMES,
	HASHER_SHARD_SECRET_ENV_NAME,
]

function isTokenSecretEnvName(value: string): value is TokenSecretEnvName {
	return TOKEN_SECRET_ENV_NAMES.some((name) => name === value)
}

export function isManagedSecretEnvName(value: string): value is ManagedSecretEnvName {
	return value === HASHER_SHARD_SECRET_ENV_NAME || isTokenSecretEnvName(value)
}
