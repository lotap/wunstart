// @refresh reset

import {appInfo} from '#/app-info.ts'

import {emailChangeRecoveryUrl} from '../auth-urls.ts'
import {EmailText} from '../components/email-typography.tsx'
import {formatEmailTime} from '../format-time.ts'
import {emailPreview} from '../preview.ts'
import {
	SecurityDetailRows,
	SecurityNotificationLayout,
	renderSecurityNotification,
} from './security-notification.tsx'
import type {SecurityNotificationContext} from './security-notification.tsx'

type EmailChangeRecoveryNoticeProps = {
	appUrl: string
	occurredAt: Date
	windowExpiresAt: Date
} & SecurityNotificationContext

export default function EmailChangeRecoveryNotice({
	appUrl,
	occurredAt,
	windowExpiresAt,
	timezone,
	...context
}: EmailChangeRecoveryNoticeProps) {
	return (
		<SecurityNotificationLayout
			appUrl={appUrl}
			preview={`Your ${appInfo.name} account email was changed`}
			heading="Your account email was changed"
		>
			<SecurityDetailRows occurredAt={occurredAt} {...context} timezone={timezone} />

			<EmailText className="mb-4">
				This email address is no longer on your {appInfo.name} account.
			</EmailText>

			<EmailText className="mb-4">If you made this change, you can ignore this email.</EmailText>

			<EmailText>
				If you didn’t, look for the code we sent you earlier. If you can’t find it, or it has
				expired, request a new one at {emailChangeRecoveryUrl(appUrl)}. You can undo the change
				until {formatEmailTime(windowExpiresAt, timezone)}.
			</EmailText>
		</SecurityNotificationLayout>
	)
}

// SAFETY: PreviewProps only feeds react-email's preview pane; the values are
// representative placeholders for the required props.
EmailChangeRecoveryNotice.PreviewProps = {
	...emailPreview,
	ipAddress: '0.0.0.0',
	occurredAt: new Date(),
	windowExpiresAt: new Date(Date.now() + 15 * 24 * 60 * 60 * 1000),
	country: 'US',
	city: 'San Francisco',
	region: 'CA',
	timezone: 'America/Los_Angeles',
	device: 'Chrome 126 on Windows (Desktop)',
} as EmailChangeRecoveryNoticeProps

export async function renderEmailChangeRecoveryNotice(
	emailChangeRecoveryNoticeProps: EmailChangeRecoveryNoticeProps,
) {
	return renderSecurityNotification(
		<EmailChangeRecoveryNotice {...emailChangeRecoveryNoticeProps} />,
		`Your ${appInfo.name} email was changed`,
	)
}
