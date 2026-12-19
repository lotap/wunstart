import {
	RESTORE_CODE_EXPIRATION,
	RESTORE_CODE_LENGTH,
	RESTORE_WINDOW,
} from '#/db/models/user-restore-grants/consts.ts'

import {localServices} from '../../../-utils/local-services.ts'
import {CommandBlock} from '../../code-block.tsx'
import {PanelLink, PanelReferences} from '../../doc-links.tsx'
import {
	InlineCode,
	MicroLabel,
	PanelHeader,
	PanelList,
	PanelRow,
	PanelSection,
	Prose,
} from '../../doc-ui.tsx'

export function EmailPanel() {
	return (
		<>
			<PanelHeader
				title="Email"
				description="Verification, notifications, rendering, and delivery."
			/>

			<PanelSection id="email-flow" title="Flow">
				<Prose>
					Email is part of auth, not a side channel. Sign-up uses verify-before-create: a six-digit
					passcode proves inbox control before a User row exists. The request response is identical
					whether the address is registered or not, so the flow cannot be used to enumerate
					accounts. See <PanelLink panel="auth">Auth</PanelLink> for the passcode tables and session
					rules.
				</Prose>
				<PanelList>
					<PanelRow label="Request" labelVariant="text">
						Rate-limited before the op runs; the lanes live in{' '}
						<PanelLink panel="abuse">Rate limits & bans</PanelLink>. A sign-in request for an
						unknown address sends the no-account notice instead of a code; the response shape stays
						the same.
					</PanelRow>
					<PanelRow label="Request paths" labelVariant="text">
						Sign-up and sign-in passcode requests require an Anon; passcode verify requires a
						registered Anon. Reverify and email-change requests require a signed-in User and a live
						session; email change also requires sudo at request and confirm time.
					</PanelRow>
					<PanelRow label="Resend" labelVariant="text">
						A re-request replaces the active row once the current code is about a minute old (
						<InlineCode>rotateExpiringCodeByEmail</InlineCode> in{' '}
						<InlineCode>src/db/models/email-verifications/queries.ts</InlineCode>). The attempt
						counter is per code and starts fresh with the new passcode by design. Signed-out
						verification charges <InlineCode>enforceAuthAttemptAllowance</InlineCode> (the network
						target always, the claimed email unless the known-network escape applies) and failure
						weight. Signed-in credential operations — <InlineCode>passwordReverify</InlineCode>,{' '}
						<InlineCode>emailReverify</InlineCode>, <InlineCode>emailChange</InlineCode>, and
						signed-in passcode requests/sends — charge the <InlineCode>ACCOUNT</InlineCode> attempt
						allowance before hashing or sending; the per-code attempt limit (
						<InlineCode>PASSCODE_MAX_ATTEMPTS_PER_CODE</InlineCode>, distinct from the auth attempt
						allowance) and failure weight also bound guesses. Auth logging excludes{' '}
						<InlineCode>USER</InlineCode> scope, so signed-in failures and sends never weigh on a{' '}
						<InlineCode>USER</InlineCode> ban. The targets, allowances, and ban scopes live in{' '}
						<PanelLink panel="abuse">Rate limits & bans</PanelLink>.
					</PanelRow>
					<PanelRow label="Deliverable mail" labelVariant="text">
						The code is rendered before the verification row commits. A render failure fails the op;
						a send failure retires the intent so a retry mints a fresh code.
					</PanelRow>
					<PanelRow label="Verify" labelVariant="text">
						A valid code creates the User or signs in, then archives the burnt intent. Sign-in sends
						the notification after commit.
					</PanelRow>
					<PanelRow label="Recovery mail" labelVariant="text">
						The first forward email change arms the anchor and sends it a recovery code (
						<InlineCode>generateNumericCode</InlineCode> in{' '}
						<InlineCode>src/db/ops/auth/_numeric-code.ts</InlineCode>). A later forward change that
						keeps the anchor sends it an informational notice. A forward change sends a confirmation
						to the previous address when it is not the anchor; a revert sends it to the removed
						address. It says the address is no longer on the account and does not offer passcode
						recovery. Anchor mail is best-effort after commit: a failed recovery-code send leaves
						the anchor resendable and never fails the change.
					</PanelRow>
					<PanelRow label="Removal mail" labelVariant="text">
						Removal sends the current address a notice with a typed full{' '}
						<InlineCode>APP_URL/reactivate-account/&lt;grant-id&gt;</InlineCode> address, a{' '}
						{RESTORE_CODE_LENGTH}-digit reactivation code with {RESTORE_CODE_EXPIRATION} expiry
						(restore also requires the stored window active; resend caps stored code expiry at the
						window deadline), and a grace period of {RESTORE_WINDOW}; a live anchor gets its own
						notice. Both are best-effort after commit. A resend rotates the code and sends a removal
						notice again without extending the window; it reuses the grant’s removal time and the
						request timezone, and omits requester evidence the grant does not store. A CURRENT
						restore with a live anchor sends the anchor its email-change recovery code after the
						restore commits.
					</PanelRow>
				</PanelList>
			</PanelSection>

			<PanelSection id="email-delivery" title="Delivery">
				<Prose>
					<InlineCode>EmailService</InlineCode> is the send facade. The transport is selected by{' '}
					<InlineCode>EMAIL_TRANSPORT</InlineCode>: development defaults to Mailpit over HTTP;
					production defaults to the Workers <InlineCode>send_email</InlineCode> binding, with{' '}
					<InlineCode>EMAIL_FALLBACK</InlineCode> behind it. The in-tree fallback is an example, not
					an endorsement — verify it or swap in your provider.
				</Prose>
				<PanelList>
					<PanelRow label="Deliverable mail" labelVariant="text">
						Passcode email for sign-up, sign-in, email reverify, and email change. Render before
						commit; a render failure fails the op. A send failure fails the op and best-effort
						retires the just-minted code so a retry mints fresh; if retirement fails, an immediate
						retry can still hit the resend floor.
					</PanelRow>
					<PanelRow label="Notifications" labelVariant="text">
						Sign-in, password-change, email-change, email-change recovery, account removal, and
						session-reuse notices. Send them best-effort after commit; failures are logged and never
						fail the op. Codes are hashed at rest and never reach the activity log; the account
						removal notice embeds the reactivation code in the same security-notification layout as
						its detail rows, while the recovery code travels only in its recovery-code email.
					</PanelRow>
					<PanelRow label="No outbox" labelVariant="text">
						Notifications are not persisted or queued. Every send — including notifications — goes
						through <InlineCode>EmailService</InlineCode>’s whole-chain retry (one retry after 250
						ms) only when the aggregate failure is <InlineCode>transient</InlineCode>. Codes are
						hashed, and bodies or tokens never reach the activity log.
					</PanelRow>
					<PanelRow label="Failure kinds" labelVariant="text">
						<InlineCode>config</InlineCode>, <InlineCode>transient</InlineCode>,{' '}
						<InlineCode>rejected</InlineCode>, and <InlineCode>ambiguous</InlineCode>. The chain
						fails over on every kind except <InlineCode>rejected</InlineCode> (rejected stops
						failover immediately); an <InlineCode>ambiguous</InlineCode> failure continues within
						the attempt but prevents the whole-chain retry. Only an all-
						<InlineCode>config</InlineCode> chain aggregates to <InlineCode>config</InlineCode> and
						does not retry; a <InlineCode>[transient, config]</InlineCode> chain still aggregates to{' '}
						<InlineCode>transient</InlineCode> and can retry.
					</PanelRow>
				</PanelList>
			</PanelSection>

			<PanelSection id="email-templates" title="Templates and preview">
				<Prose>
					Templates use React Email through the shared{' '}
					<InlineCode>src/email/components/email-layout.tsx</InlineCode>: tinted page, card,
					wordmark, and footer. <InlineCode>X.PreviewProps</InlineCode> supplies preview data;{' '}
					<InlineCode>renderX()</InlineCode> returns the subject, HTML, and text via a dual render.
					The Tailwind config is hex-only because the email inliner cannot handle the app’s oklch
					tokens. Inter is declared but not loaded; the system stack is the real fallback.
				</Prose>
				<Prose>
					The removal notice is <InlineCode>account-removal-notice.tsx</InlineCode>, built on the
					security-notification layout with current and anchor variants; a CURRENT restore with a
					live anchor reuses the email-change recovery-code template for the fresh anchor code.
				</Prose>
				<Prose>
					The wordmark URL is built from <InlineCode>APP_URL</InlineCode> plus the{' '}
					<InlineCode>wordmarkPath</InlineCode> constant in the layout. Rebranding replaces the
					asset and updates that constant. Preview values live in{' '}
					<InlineCode>src/email/preview.ts</InlineCode> and point at the app on{' '}
					<InlineCode>http://localhost:3000</InlineCode>, so keep the app dev server up alongside
					the preview.
				</Prose>
				<MicroLabel>Run this in a terminal</MicroLabel>
				<div className="max-w-md">
					<CommandBlock command={localServices.reactEmailCommand} label="React Email dev command" />
				</div>
			</PanelSection>

			<PanelSection id="email-security" title="Security and UX">
				<Prose>
					Account and security email contains no links or CTAs. The action is a code or a typed
					address, never a button, so the product does not train people to click links in mail.
				</Prose>
				<PanelList>
					<PanelRow label="No links" labelVariant="text">
						Verification codes, security details, the no-account sign-up address, and the removal
						reactivation address are plain content. Addresses are shown as text, not links.
					</PanelRow>
					<PanelRow label="Light-only" labelVariant="text">
						<InlineCode>color-scheme</InlineCode> and{' '}
						<InlineCode>supported-color-schemes</InlineCode> keep the email light. Do not add a dark
						wordmark swap: <InlineCode>prefers-color-scheme</InlineCode> can report dark while the
						card stays light, and Gmail and Outlook ignore full dark variants.
					</PanelRow>
					<PanelRow label="No enumeration" labelVariant="text">
						Registered and unregistered addresses get the same response. Only the inbox owner sees
						whether an account exists.
					</PanelRow>
				</PanelList>
			</PanelSection>

			<PanelSection id="email-configuration" title="Configuration">
				<Prose>
					Development uses the defaults below. Production must set <InlineCode>APP_URL</InlineCode>{' '}
					to the public origin and <InlineCode>EMAIL_FROM</InlineCode> to a verified sender.
				</Prose>
				<PanelList>
					<PanelRow label="EMAIL_FROM">
						Sender address. Defaults to <InlineCode>noreply@wunstart.com</InlineCode>; override it
						for your domain.
					</PanelRow>
					<PanelRow label="APP_URL">
						Public origin used to build the wordmark, footer URL text, account recovery and
						reactivation addresses, and the sign-up address, and to gate every rendered{' '}
						<InlineCode>href</InlineCode>/<InlineCode>src</InlineCode> to its origin. Trailing
						slashes are trimmed from the built account addresses. Defaults to{' '}
						<InlineCode>http://localhost:3000</InlineCode>.
					</PanelRow>
					<PanelRow label="EMAIL_TRANSPORT">
						The transport schemas in <InlineCode>src/email/layer.ts</InlineCode> own the accepted
						values; development defaults to Mailpit, production to{' '}
						<InlineCode>sendemail</InlineCode>.
					</PanelRow>
					<PanelRow label="EMAIL_FALLBACK">
						Comma-separated fallback transports. The default chain in{' '}
						<InlineCode>src/email/layer.ts</InlineCode> is <InlineCode>brevo</InlineCode> in
						production and empty in development.
					</PanelRow>
					<PanelRow label="MAILPIT_URL">
						Local Mailpit endpoint used by the development transport.
					</PanelRow>
				</PanelList>
			</PanelSection>

			<PanelReferences
				links={[
					{label: 'React Email documentation', href: 'https://react.email/docs'},
					{label: 'React Email CLI', href: 'https://react.email/docs/cli'},
					{
						label: 'Cloudflare Email Workers',
						href: 'https://developers.cloudflare.com/workers/runtime-apis/bindings/send-email/',
					},
					{
						label: 'Brevo transactional email',
						href: 'https://developers.brevo.com/docs/send-a-transactional-email',
					},
				]}
			/>
		</>
	)
}
