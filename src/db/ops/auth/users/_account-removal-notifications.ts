import {Effect} from 'effect'

import {formatUserAgent} from '#/db/ops/auth/_user-agent.ts'
import {EmailService, toEmailRenderError} from '#/email/service.ts'
import {renderAccountRemovalNotice} from '#/email/templates/account-removal-notice.tsx'

/** Request context shared by the removal notice's security-detail block. */
type AccountRemovalNoticeContext = {
	to: string
	code: string
	grantId: string
	kind: 'CURRENT' | 'ANCHOR'
	occurredAt: Date
	windowExpiresAt: Date
	ipAddress: string
	userAgent: string
	country: string
	city: string | null
	region: string | null
	timezone: string | null
}

/**
 * Mails one restore grant its code and typed restore address. A send failure is
 * logged by the caller; the removal has already committed.
 */
export const sendAccountRemovalNotice = Effect.fn('sendAccountRemovalNotice')(function* ({
	to,
	code,
	grantId,
	kind,
	occurredAt,
	windowExpiresAt,
	ipAddress,
	userAgent,
	country,
	city,
	region,
	timezone,
}: AccountRemovalNoticeContext) {
	const {send, appUrl} = yield* EmailService

	const {html, text, subject} = yield* Effect.tryPromise({
		try: () =>
			renderAccountRemovalNotice({
				appUrl,
				code,
				grantId,
				kind,
				occurredAt,
				windowExpiresAt,
				ipAddress,
				country,
				city,
				region,
				timezone,
				device: formatUserAgent(userAgent),
			}),
		catch: toEmailRenderError,
	})

	yield* send({to, subject, html, text})
})
