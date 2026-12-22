// @refresh reset

import {appInfo} from '#/app-info.ts'
import {RESTORE_CODE_EXPIRATION, RESTORE_WINDOW} from '#/db/models/user-restore-grants/consts.ts'
import type {RestoreGrantKind} from '#/db/models/user-restore-grants/schemas.ts'

import {restoreUserUrl} from '../auth-urls.ts'
import {EmailAddress} from '../components/email-address.tsx'
import {EmailCode} from '../components/email-code.tsx'
import {EmailSmallText, EmailText} from '../components/email-typography.tsx'
import {formatEmailTime} from '../format-time.ts'
import {emailPreview} from '../preview.ts'
import {
	SecurityDetailRows,
	SecurityNotificationLayout,
	renderSecurityNotification,
} from './security-notification.tsx'
import type {SecurityNotificationContext} from './security-notification.tsx'

type AccountRemovalNoticeProps = {
	appUrl: string
	code: string
	/** The restore grant's public handle; the reactivation page's only identifier */
	grantId: string
	kind: RestoreGrantKind
	occurredAt: Date
	windowExpiresAt: Date
} & SecurityNotificationContext

export default function AccountRemovalNotice({
	appUrl,
	code,
	grantId,
	kind,
	occurredAt,
	windowExpiresAt,
	timezone,
	...context
}: AccountRemovalNoticeProps) {
	const isAnchor = kind === 'ANCHOR'
	const restoreUrl = restoreUserUrl(appUrl, grantId)

	return (
		<SecurityNotificationLayout
			appUrl={appUrl}
			preview={
				isAnchor
					? `A ${appInfo.name} account that used this email address was removed`
					: `Open this address to reactivate your removed ${appInfo.name} account`
			}
			heading="Your account was removed"
		>
			<SecurityDetailRows occurredAt={occurredAt} {...context} timezone={timezone} />

			<EmailText className="mb-4">
				{isAnchor
					? `The ${appInfo.name} account that previously used this email address was removed. You can reactivate it with this address until the deadline below. If you don’t wish to reactivate the account, you can ignore this email.`
					: `The ${appInfo.name} account for this email address was removed. You have ${RESTORE_WINDOW} to reactivate it. If you don’t wish to reactivate the account, you can ignore this email.`}
			</EmailText>

			<EmailText className="mb-4">To reactivate your account, open this address:</EmailText>

			<EmailAddress address={restoreUrl} />

			<EmailText className="mb-4">Then enter the reactivation code:</EmailText>

			<EmailCode code={code} />

			<EmailSmallText className="mb-2">
				The code works for up to {RESTORE_CODE_EXPIRATION}. You can reactivate the account until{' '}
				{formatEmailTime(windowExpiresAt, timezone)}. If it has expired, request a new one from that
				page.
			</EmailSmallText>

			<EmailSmallText>
				Don’t share this code with anyone. We’ll never ask you for it.
			</EmailSmallText>
		</SecurityNotificationLayout>
	)
}

// SAFETY: PreviewProps only feeds react-email's preview pane; the values are
// representative placeholders for the required props.
AccountRemovalNotice.PreviewProps = {
	...emailPreview,
	code: '12345678',
	grantId: '00000000-0000-4000-8000-000000000000',
	kind: 'CURRENT',
	occurredAt: new Date(),
	windowExpiresAt: new Date(Date.now() + 15 * 24 * 60 * 60 * 1000),
	ipAddress: '0.0.0.0',
	country: 'US',
	city: 'San Francisco',
	region: 'CA',
	timezone: 'America/Los_Angeles',
	device: 'Chrome 126 on Windows (Desktop)',
} as AccountRemovalNoticeProps

export async function renderAccountRemovalNotice(
	accountRemovalNoticeProps: AccountRemovalNoticeProps,
) {
	const subject =
		accountRemovalNoticeProps.kind === 'ANCHOR'
			? `The ${appInfo.name} account for your previous email address was removed`
			: `Your ${appInfo.name} account was removed`

	return renderSecurityNotification(
		<AccountRemovalNotice {...accountRemovalNoticeProps} />,
		subject,
	)
}
