import {Schema} from 'effect'

import {createOpsFailure, OpsErrorSchema, type OpsFailureFields} from '#/db/ops/ops-error.ts'

/**
 * Framework control error: the caller was rejected by ban/rate-limit logic.
 * The class is the control signal: `runOp` answers the refusal directly with a
 * 429 carrying this failure's message, without charging the in-memory limiter.
 * The persisted audit row keeps its `failureCause` by convention. Construct via
 * {@link rateLimitFailure}; the auth attempt allowance has its own class, so
 * this stays single-meaning.
 */
export class RateLimitError extends Schema.TaggedError<
	RateLimitError,
	{readonly brand: unique symbol}
>()('RateLimitError', OpsErrorSchema) {}

/**
 * Constructs the framework's rate-limit rejection: standardizes the audit
 * cause (`'RATE_LIMIT'`) and the ban-threshold weight. The message stays
 * caller-supplied (ops surface their own safe phrasing).
 *
 * `failedCredential` is deliberately not accepted: a RATE_LIMIT denial must
 * never carry a credential into its persisted activity, or every denial feeds
 * weight back into the FAILED_CREDENTIAL grouping set and lets an attacker
 * cycling IPs extend a credential ban indefinitely. Pass the attacked email
 * through `meta: {credential}` instead, recorded for audit and invisible to
 * aggregation. The compile-time omission makes regressing to a
 * credential-carrying payload a type error.
 */
export const rateLimitFailure = (
	fields: Omit<OpsFailureFields, 'failureCause' | 'rateAllowance' | 'failedCredential'>,
) => createOpsFailure(RateLimitError)({...fields, failureCause: 'RATE_LIMIT', rateAllowance: 1})
