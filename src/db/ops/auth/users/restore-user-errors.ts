import {Schema} from 'effect'

import {OpsErrorSchema} from '#/db/ops/ops-error.ts'

/** The grant resolved but its stored window closed. */
export class RestoreGrantExpiredError extends Schema.TaggedError<
	RestoreGrantExpiredError,
	{readonly brand: unique symbol}
>()('RestoreGrantExpiredError', OpsErrorSchema) {}

/** Another restore already closed the grant group. */
export class RestoreAlreadyCompletedError extends Schema.TaggedError<
	RestoreAlreadyCompletedError,
	{readonly brand: unique symbol}
>()('RestoreAlreadyCompletedError', OpsErrorSchema) {}
