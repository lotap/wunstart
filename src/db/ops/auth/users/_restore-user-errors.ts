import {Schema} from 'effect'

import {OpsErrorSchema} from '#/db/ops/ops-error.ts'

/**
 * The restore grant resolved but its stored window closed. The page shows the
 * terminal "link expired" state instead of a code form that cannot succeed.
 */
export class RestoreLinkExpiredError extends Schema.TaggedError<
	RestoreLinkExpiredError,
	{readonly brand: unique symbol}
>()('RestoreLinkExpiredError', OpsErrorSchema) {}

/**
 * Another restore already closed the grant group, usually a second submission
 * or another tab. The page points the owner at sign-in instead of asking for a
 * code.
 */
export class RestoreAlreadyCompletedError extends Schema.TaggedError<
	RestoreAlreadyCompletedError,
	{readonly brand: unique symbol}
>()('RestoreAlreadyCompletedError', OpsErrorSchema) {}
