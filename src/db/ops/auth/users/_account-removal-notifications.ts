import {Effect} from 'effect'

import type {RestoreGrantKind} from '#/db/models/user-restore-grants/schemas.ts'
import {formatUserAgent} from '#/db/ops/auth/_user-agent.ts'
import {EmailService, toEmailRenderError} from '#/email/service.ts'
import {renderAccountRemovalNotice} from '#/email/templates/account-removal-notice.tsx'
import type {SecurityNotificationContext} from '#/email/templates/security-notification.tsx'

/**
 * Grant facts plus optional request evidence captured for a removal notice. A
 * resend supplies the grant facts and request timezone, omitting IP/location
 * and device evidence the grant does not store.
 */
type AccountRemovalNoticeContext = {
	to: string
	code: string
	grantId: string
	kind: RestoreGrantKind
	occurredAt: Date
	windowExpiresAt: Date
	userAgent?: string
} & Omit<SecurityNotificationContext, 'device'>

/**
 * Mails one restore grant its code and typed restore address. A send failure is
 * logged by the caller; the removal has already committed.
 */
export const sendAccountRemovalNotice = Effect.fn('sendAccountRemovalNotice')(function* ({
	to,
	userAgent,
	...notice
}: AccountRemovalNoticeContext) {
	const {send, appUrl} = yield* EmailService

	const {html, text, subject} = yield* Effect.tryPromise({
		try: () =>
			renderAccountRemovalNotice({
				appUrl,
				...notice,
				device: userAgent ? formatUserAgent(userAgent) : null,
			}),
		catch: toEmailRenderError,
	})

	yield* send({to, subject, html, text})
})
