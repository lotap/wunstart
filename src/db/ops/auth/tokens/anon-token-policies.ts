import type {JwtFailureVerdict, TokenFailurePolicy} from './_jwt-utils.ts'

/**
 * Anon-JWS policy. An expired token is routine: the middleware treats it as
 * absent and issues a fresh identity, so it carries no weight. Only a known-key-id
 * signature or payload failure is a failed presentation.
 */
export const ANON_TOKEN_FAILURES = {
	'expired': {failureCause: 'EXPIRED_JWS', rateAllowance: Infinity},
	'invalid': {failureCause: 'INVALID_JWS', rateAllowance: 3},
	'unknown-key-id': {failureCause: 'UNKNOWN_KEY_ID', rateAllowance: Infinity},
} as const satisfies Record<Exclude<JwtFailureVerdict, 'hkdf'>, TokenFailurePolicy>
