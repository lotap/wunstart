import {queryOptions} from '@tanstack/react-query'
import {Result, Schema} from 'effect'

export const LocalStorageEmailSchema = Schema.Struct({
	email: Schema.String, // Allows incomplete addresses; the email schema is stricter
	expiresAt: Schema.DateTimeUtcFromString,
})

export const LocalStorageAuthFormStateSchema = Schema.Struct({
	step: Schema.Finite,
	expiresAt: Schema.DateTimeUtcFromString,
})

/** What a passcode request returns: the row's expiry and the moment a resend is allowed */
export type PasscodeRequestResult = {expiresAt: Date; resendAvailableAt: Date}

/** The server function that requests a code email. Closed over its inputs, so callers invoke it with no arguments */
export type RequestEmailPasscodeServerFn = () => Promise<PasscodeRequestResult>

export const passcodeRequestQueryOptions = ({
	serverFn,
	email,
	intent,
}: {
	serverFn: RequestEmailPasscodeServerFn
	email: string
	intent: 'sign-up' | 'sign-in' | 'reverify' | 'email-change'
}) =>
	queryOptions({
		queryKey: ['passcodeRequest', email, intent],
		queryFn: () => serverFn(),
		select: (data) =>
			Result.getOrThrow(
				Schema.decodeResult(
					Schema.Struct({
						expiresAt: Schema.DateTimeUtcFromDate,
						resendAvailableAt: Schema.DateTimeUtcFromDate,
					}),
				)(data),
			),
		staleTime: ({state: {data}}) => (data ? data.expiresAt.getTime() - Date.now() : 60 * 1000),
		gcTime: 15 * 60 * 1000,
		enabled: false,
	})

export type PasscodeRequestQueryOptions = ReturnType<typeof passcodeRequestQueryOptions>
