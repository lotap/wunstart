import {Schema} from 'effect'

/**
 * Wire shape for a server-function error whose message was sanitized at the
 * server boundary. A plain object is used because the Error serializer keeps
 * only an Error's message, which would lose a marker property.
 */
export const UserFacingServerErrorSchema = Schema.Struct({
	userFacingMessage: Schema.String,
})

export type UserFacingServerError = typeof UserFacingServerErrorSchema.Type
