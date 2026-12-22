import {Schema} from 'effect'

import {SERVICE_UNAVAILABLE_MESSAGE} from '#/db/ops/messages.ts'
import {createOpsFailure, OpsErrorSchema, type OpsFailureFields} from '#/db/ops/ops-error.ts'

/**
 * Framework control error for a temporary infrastructure/lock-contention
 * failure after bounded retries are exhausted. `runOp` answers it as a direct
 * 503, and it carries weight 0 so it cannot feed ban thresholds.
 */
export class ServiceUnavailableError extends Schema.TaggedError<
	ServiceUnavailableError,
	{readonly brand: unique symbol}
>()('ServiceUnavailableError', OpsErrorSchema) {}

/**
 * Constructs the transient/unavailable failure with the shared safe message.
 * Weight 0 (`rateAllowance: Infinity`) keeps contention failures out of ban
 * weight; `meta` may carry sanitized diagnostics only.
 */
export const serviceUnavailableFailure = (
	fields: Omit<
		OpsFailureFields,
		'failureCause' | 'rateAllowance' | 'failedCredential' | 'message'
	> = {},
) =>
	createOpsFailure(ServiceUnavailableError)({
		...fields,
		failureCause: 'SERVICE_UNAVAILABLE',
		rateAllowance: Infinity,
		message: SERVICE_UNAVAILABLE_MESSAGE,
	})
