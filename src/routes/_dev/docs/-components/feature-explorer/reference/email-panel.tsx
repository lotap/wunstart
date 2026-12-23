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
						unknown address sends the no-account notice instead of a code, and an email-change
						request for an address owned by another account sends an already-in-use notice instead
						of a code; the response shape stays the same. An unauthenticated request for an existing
						account whose request network is a live trusted source skips only the credential ban
						(IP/Anon bans, resend floor, send weight, and attempt bounds still apply). The
						trusted-source lookup is an advisory pre-check; see{' '}
						<PanelLink panel="abuse">Rate limits & bans</PanelLink> for the accepted residual.
						Unknown emails, new sign-up accounts, and authenticated requests keep the strict block.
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
						counter is per code and starts fresh with the new passcode by design. An exhausted row
						stays active but refuses further guesses until expiry or resend, so a correct check
						already in flight can finish; the daily archive job moves expired rows past{' '}
						<InlineCode>EMAIL_VERIFICATION_RETENTION_WINDOW</InlineCode> to the archive twin.
						Signed-out verification charges <InlineCode>enforceAuthAttemptAllowance</InlineCode>{' '}
						(the network target always, the claimed email unless the trusted-source escape applies)
						and failure weight. Signed-in credential operations —{' '}
						<InlineCode>passwordReverify</InlineCode>, <InlineCode>emailReverify</InlineCode>,{' '}
						<InlineCode>emailChange</InlineCode>, and signed-in passcode requests/sends — charge the{' '}
						<InlineCode>ACCOUNT</InlineCode> attempt allowance before hashing or sending; the
						per-code attempt limit (<InlineCode>PASSCODE_MAX_ATTEMPTS_PER_CODE</InlineCode>,
						distinct from the auth attempt allowance) and failure weight also bound guesses. Auth
						logging excludes <InlineCode>USER</InlineCode> scope, so signed-in failures and sends
						never weigh on a <InlineCode>USER</InlineCode> ban. The targets, allowances, and ban
						scopes live in <PanelLink panel="abuse">Rate limits & bans</PanelLink>.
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
						window deadline), and a grace period of {RESTORE_WINDOW} for the current address; a live
						anchor gets its own notice preserving the anchor’s original deadline. Both are
						best-effort after commit. A resend rotates the code and sends a removal notice again
						without extending the window; it reuses the grant’s removal time and the request
						timezone, and omits requester evidence the grant does not store. A CURRENT restore with
						a live anchor sends the anchor its email-change recovery code after the restore commits.
					</PanelRow>
				</PanelList>
			</PanelSection>

			<PanelSection id="email-delivery" title="Delivery">
				<Prose>
					<InlineCode>EmailService</InlineCode> is the send facade. The registry fixes the sender
					chain and three slots: <InlineCode>EMAIL_TRANSPORT_PRIMARY</InlineCode> (required),{' '}
					<InlineCode>_SECONDARY</InlineCode>, and <InlineCode>_TERTIARY</InlineCode>. Development
					defaults to Mailpit as the whole service; production defaults to the Workers{' '}
					<InlineCode>send_email</InlineCode> binding, with optional transports in slot order. The
					in-tree Brevo transport is an example, not an endorsement — verify it or swap in your
					provider.
				</Prose>
				<PanelList>
					<PanelRow label="Deliverable mail" labelVariant="text">
						Passcode email for sign-up, sign-in, email reverify, and email change; an email-change
						target owned by another account gets an already-in-use notice instead. Render before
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
						On a request the ban pre-check allows, registered and unregistered addresses get the
						same response. Only the inbox owner sees whether an account exists. A credential-banned
						trusted-source request proceeds while an unknown or untrusted one gets 429; that
						accepted account/trust oracle is owned by the trusted-source escape.
					</PanelRow>
				</PanelList>
			</PanelSection>

			<PanelSection id="email-configuration" title="Configuration">
				<Prose>
					Values live in the environment table:{' '}
					<PanelLink panel="configuration">Configuration</PanelLink>. The transport list, slots, and
					defaults are in <InlineCode>src/email/transports/registry.ts</InlineCode>; bindings are in{' '}
					<InlineCode>src/infra/email.ts</InlineCode>.
				</Prose>
				<Prose>
					To add a provider, add the transport module and its registry entry, then wire it in{' '}
					<InlineCode>src/email/layer.ts</InlineCode>: add its service and sender, yield the service
					in <InlineCode>emailServiceLayer</InlineCode>, add its entry to{' '}
					<InlineCode>senders</InlineCode>, and merge its layer in{' '}
					<InlineCode>Layer.mergeAll</InlineCode>. Add <InlineCode>providerEnv</InlineCode> in{' '}
					<InlineCode>src/infra/email.ts</InlineCode>, then select it in a slot and set its declared
					secret.
				</Prose>
			</PanelSection>

			<PanelReferences
				links={[
					{label: 'React Email documentation', href: 'https://react.email/docs'},
					{label: 'React Email CLI', href: 'https://react.email/docs/cli'},
					{
						label: 'Cloudflare Email Service',
						href: 'https://developers.cloudflare.com/email-service/',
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
