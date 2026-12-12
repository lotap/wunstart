// @refresh reset

import {appInfo} from '#/app-info.ts'

import {emailChangeRecoveryUrl} from '../auth-urls.ts'
import {EmailText} from '../components/email-typography.tsx'
import {emailPreview} from '../preview.ts'
import {
	SecurityDetailRows,
	SecurityNotificationLayout,
	renderSecurityNotification,
} from './security-notification.tsx'
import type {SecurityNotificationContext} from './security-notification.tsx'

type EmailChangeConfirmationProps = {
	appUrl: string
	occurredAt: Date
} & SecurityNotificationContext

export default function EmailChangeConfirmation({
	appUrl,
	occurredAt,
	...context
}: EmailChangeConfirmationProps) {
	return (
		<SecurityNotificationLayout
			appUrl={appUrl}
			preview={`Your ${appInfo.name} email was changed`}
			heading="Your account email was changed"
		>
			<SecurityDetailRows occurredAt={occurredAt} {...context} />

			<EmailText className="mb-4">
				This email address is no longer on your {appInfo.name} account.
			</EmailText>

			<EmailText className="mb-4">If you made this change, you can ignore this email.</EmailText>

			<EmailText>
				If you didn’t, you can undo it. Go to {emailChangeRecoveryUrl(appUrl)} and enter the email
				address you used before these changes. We’ll send a code there.
			</EmailText>
		</SecurityNotificationLayout>
	)
}

// SAFETY: PreviewProps only feeds react-email's preview pane; the values are
// representative placeholders for the required props.
EmailChangeConfirmation.PreviewProps = {
	...emailPreview,
	ipAddress: '0.0.0.0',
	occurredAt: new Date(),
	country: 'US',
	city: 'San Francisco',
	region: 'CA',
	timezone: 'America/Los_Angeles',
	device: 'Chrome 126 on Windows (Desktop)',
} as EmailChangeConfirmationProps

export async function renderEmailChangeConfirmation(
	emailChangeConfirmationProps: EmailChangeConfirmationProps,
) {
	return renderSecurityNotification(
		<EmailChangeConfirmation {...emailChangeConfirmationProps} />,
		`Your ${appInfo.name} email was changed`,
	)
}
