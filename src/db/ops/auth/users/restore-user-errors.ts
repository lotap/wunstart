import {Schema} from 'effect'

import {OpsErrorSchema} from '#/db/ops/ops-error.ts'

/** The grant resolved but its stored window closed. */
export class RestoreLinkExpiredError extends Schema.TaggedError<
	RestoreLinkExpiredError,
	{readonly brand: unique symbol}
>()('RestoreLinkExpiredError', OpsErrorSchema) {}

/** Another restore already closed the grant group. */
export class RestoreAlreadyCompletedError extends Schema.TaggedError<
	RestoreAlreadyCompletedError,
	{readonly brand: unique symbol}
>()('RestoreAlreadyCompletedError', OpsErrorSchema) {}
