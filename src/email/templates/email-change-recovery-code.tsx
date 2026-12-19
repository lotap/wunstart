// @refresh reset

import {render} from 'react-email'

import {appInfo} from '#/app-info.ts'
import {RECOVERY_CODE_EXPIRATION} from '#/db/models/email-change-recoveries/consts.ts'

import {emailChangeRecoveryUrl} from '../auth-urls.ts'
import {EmailCode} from '../components/email-code.tsx'
import {EmailLayout} from '../components/email-layout.tsx'
import {EmailHeading, EmailSmallText, EmailText} from '../components/email-typography.tsx'
import {formatEmailTime} from '../format-time.ts'
import {emailPreview} from '../preview.ts'

type EmailChangeRecoveryCodeProps = {
	code: string
	appUrl: string
	windowExpiresAt: Date
	timezone: string | null
}

export default function EmailChangeRecoveryCode({
	code,
	appUrl,
	windowExpiresAt,
	timezone,
}: EmailChangeRecoveryCodeProps) {
	return (
		<EmailLayout
			appUrl={appUrl}
			preview={`Use this code to undo the change to your ${appInfo.name} email`}
			align="center"
		>
			<EmailHeading className="mb-4">Your email address was changed</EmailHeading>
			<EmailText className="mb-4">
				Someone changed the email address on your {appInfo.name} account. If you made this change,
				you can ignore this email.
			</EmailText>
			<EmailText className="mb-6">
				If you didn’t, go to {emailChangeRecoveryUrl(appUrl)} and enter this code to undo it. Your
				account will go back to this email address.
			</EmailText>
			<EmailCode code={code} />
			<EmailSmallText className="mb-2">
				This code works for up to {RECOVERY_CODE_EXPIRATION}. You can undo the change until{' '}
				{formatEmailTime(windowExpiresAt, timezone)}. If the code has expired, request a new one at{' '}
				{emailChangeRecoveryUrl(appUrl)}.
			</EmailSmallText>
			<EmailSmallText>
				Don’t share this code with anyone. We’ll never ask you for it.
			</EmailSmallText>
		</EmailLayout>
	)
}

// SAFETY: PreviewProps only feeds react-email's preview pane; the values are
// representative placeholders for the required props.
EmailChangeRecoveryCode.PreviewProps = {
	...emailPreview,
	code: '12345678',
	windowExpiresAt: new Date(Date.now() + 15 * 24 * 60 * 60 * 1000),
	timezone: 'America/Los_Angeles',
} as EmailChangeRecoveryCodeProps

const subject = `Your ${appInfo.name} email was changed`

export async function renderEmailChangeRecoveryCode(
	emailChangeRecoveryCodeProps: EmailChangeRecoveryCodeProps,
) {
	const component = <EmailChangeRecoveryCode {...emailChangeRecoveryCodeProps} />

	const [html, text] = await Promise.all([render(component), render(component, {plainText: true})])

	return {subject, html, text}
}
