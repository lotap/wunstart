import {sql} from 'drizzle-orm'
import {Effect} from 'effect'

import type {Tx} from './types.ts'

/** Builds one namespaced transaction advisory-lock key from logical scope parts. */
export const lockScopeKey = (namespace: string, ...parts: ReadonlyArray<string | bigint>) =>
	[namespace, ...parts.map(String)].join(':')

/** Locks logical scopes in sorted transaction-scoped advisory lock order. */
export const lockScopes = Effect.fn('lockScopes')(function* (keys: Iterable<string>, tx: Tx) {
	// oxlint-disable-next-line unicorn/no-array-sort
	const sorted = [...new Set(keys)].sort()

	for (const key of sorted) {
		yield* tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`)
	}
})
