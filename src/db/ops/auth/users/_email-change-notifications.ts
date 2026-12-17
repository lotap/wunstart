import {Effect} from 'effect'

import {formatUserAgent} from '#/db/ops/auth/_user-agent.ts'
import {EmailService, toEmailRenderError} from '#/email/service.ts'
import {renderEmailChangeConfirmation} from '#/email/templates/email-change-confirmation.tsx'
import {renderEmailChangeRecoveryCode} from '#/email/templates/email-change-recovery-code.tsx'
import {renderEmailChangeRecoveryNotice} from '#/email/templates/email-change-recovery-notice.tsx'

/** Request context shared by the security-detail blocks in the change emails. */
type SecurityEmailContext = {
	occurredAt: Date
	ipAddress: string
	userAgent: string
	country: string
	city: string | null
	region: string | null
	timezone: string | null
}

const detailContext = ({
	occurredAt,
	ipAddress,
	userAgent,
	country,
	city,
	region,
	timezone,
}: SecurityEmailContext) => ({
	occurredAt,
	ipAddress,
	country,
	city,
	region,
	timezone,
	device: formatUserAgent(userAgent),
})

/** The address a change left. It never receives a usable code. */
export const sendEmailChangeConfirmation = Effect.fn('sendEmailChangeConfirmation')(function* ({
	to,
	...context
}: {to: string} & SecurityEmailContext) {
	const {send, appUrl} = yield* EmailService

	const {html, text, subject} = yield* Effect.tryPromise({
		try: () => renderEmailChangeConfirmation({appUrl, ...detailContext(context)}),
		catch: toEmailRenderError,
	})

	yield* send({to, subject, html, text})
})

/** The only message that carries a usable recovery code; it goes to the anchor. */
export const sendEmailChangeRecoveryCode = Effect.fn('sendEmailChangeRecoveryCode')(function* ({
	to,
	code,
	windowExpiresAt,
	timezone,
}: {
	to: string
	code: string
	windowExpiresAt: Date
	timezone: string | null
}) {
	const {send, appUrl} = yield* EmailService

	const {html, text, subject} = yield* Effect.tryPromise({
		try: () => renderEmailChangeRecoveryCode({appUrl, code, windowExpiresAt, timezone}),
		catch: toEmailRenderError,
	})

	yield* send({to, subject, html, text})
})

/** A later forward change keeps the anchor but never re-sends its old code. */
export const sendEmailChangeRecoveryNotice = Effect.fn('sendEmailChangeRecoveryNotice')(function* ({
	to,
	windowExpiresAt,
	...context
}: {to: string; windowExpiresAt: Date} & SecurityEmailContext) {
	const {send, appUrl} = yield* EmailService

	const {html, text, subject} = yield* Effect.tryPromise({
		try: () =>
			renderEmailChangeRecoveryNotice({appUrl, windowExpiresAt, ...detailContext(context)}),
		catch: toEmailRenderError,
	})

	yield* send({to, subject, html, text})
})
