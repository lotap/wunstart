import {HASHING_CONFIG} from '#/db/ops/auth/_hashing-config.ts'

/**
 * The PHC layout must include the salt and digest segments, not just the
 * parameter prefix; an incomplete hash is malformed and must be flagged for
 * rehash rather than accepted as current.
 */
const ARGON2_PHC_PATTERN =
	/^\$argon2id\$v=(\d{1,10})\$m=(\d{1,10}),t=(\d{1,10}),p=(\d{1,3})\$[A-Za-z0-9+/]{11,64}\$[A-Za-z0-9+/]{16,86}$/

export function needsRehash(hash: string): boolean {
	const match = ARGON2_PHC_PATTERN.exec(hash)

	if (!match) return true
	const [, version, m, t, p] = match.map(Number)

	if (version === undefined || m === undefined || t === undefined || p === undefined) return true

	return version !== 19 || m < HASHING_CONFIG.m || t < HASHING_CONFIG.t || p < HASHING_CONFIG.p
}
