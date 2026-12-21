// @refresh reset

import {render} from 'react-email'

import {appInfo} from '#/app-info.ts'

import {EmailLayout} from '../components/email-layout.tsx'
import {EmailHeading, EmailText} from '../components/email-typography.tsx'
import {emailPreview} from '../preview.ts'

type EmailAlreadyInUseProps = {
	/** Public app URL, used by the shared wordmark and footer */
	appUrl: string
}

export default function EmailAlreadyInUse({appUrl}: EmailAlreadyInUseProps) {
	return (
		<EmailLayout
			appUrl={appUrl}
			preview={`Someone tried to use this email for a different ${appInfo.name} account`}
			align="center"
		>
			<EmailHeading className="mb-4">This email already has an account</EmailHeading>
			<EmailText className="mb-4">
				Someone tried to use this email address for a different {appInfo.name} account. This address
				already belongs to an account, so no changes were made.
			</EmailText>
			<EmailText>
				If this was you, sign in with this address instead. If not, you can ignore this email.
			</EmailText>
		</EmailLayout>
	)
}

// SAFETY: PreviewProps only feeds react-email's preview pane; the values are
// representative placeholders for the required props.
EmailAlreadyInUse.PreviewProps = {
	...emailPreview,
} as EmailAlreadyInUseProps

export async function renderEmailAlreadyInUse(appUrl: string) {
	const component = <EmailAlreadyInUse appUrl={appUrl} />
	const [html, text] = await Promise.all([render(component), render(component, {plainText: true})])

	return {subject: `This email already has a ${appInfo.name} account`, html, text}
}
