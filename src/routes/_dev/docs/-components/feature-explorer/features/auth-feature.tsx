import {RESTORE_CODE_LENGTH, RESTORE_WINDOW} from '#/db/models/user-restore-grants/consts.ts'

import {CodeBlock, PromptBlock} from '../../code-block.tsx'
import {PanelLink} from '../../doc-links.tsx'
import {InlineCode, PanelList, PanelRow, PanelSection, Prose} from '../../doc-ui.tsx'
import {FeatureActions, FeatureShell} from '../feature-blocks.tsx'

const routeGroups = `src/routes/
  _auth-protected/reports/route.tsx   // signed-in only
  _auth-dynamic/(home)/index.tsx      // renders for everyone
  _auth-anon/about/route.tsx          // public`

const protectedServerFn = `export const handleGetUserProfile = createAuthenticatedServerFn({method: 'GET'})
	.handler(async ({context: {auth: {userId}, ipAddress}}) => {
		return await runOp({
			op: getUserProfile,
			data: {userId, ipAddress},
			layers: [authLayer, dbLayer],
		})
	})`

const actions = [
	{
		label: 'Create account',
		description: 'Verify an email with a six-digit passcode.',
		href: '/sign-up',
	},
	{label: 'Sign in', description: 'Use your email and password.', href: '/sign-in'},
	{
		label: 'Recover email',
		description:
			'Changed your email by mistake? Undo it with the code we sent to your old address.',
		href: '/recover-email',
	},
	{
		label: 'Settings',
		description: 'Change email or password, review sessions, or remove your account.',
		href: '/settings',
	},
]

const googlePrompt =
	'Add Google OAuth sign-in. Add a callback route, match or create a User by verified email, reuse createSession and retireAnon, and store the provider subject on the User.'

const passkeyPrompt =
	'Add passkey sign-in. Register a WebAuthn credential from Settings, store the credential id and public key per User, and add a sign-in button that resolves a User then reuses createSession and retireAnon.'

const totpPrompt =
	'Add TOTP two-factor. Enroll a secret in Settings, require a six-digit code after password verification and before session creation, and issue recovery codes. Store the secret encrypted at rest.'

/** Catalog entry for the auth feature. Details live in the Auth reference panel. */
export function AuthFeature() {
	return (
		<FeatureShell title="Auth" summary="Create accounts, verify emails, and keep sessions secure.">
			<PanelSection id="auth-pages" title="Built-in pages">
				<Prose>
					The app ships with sign-up, sign-in, account settings, and the signed-out recover-email
					and account-reactivation pages. Open one to see the flow, or start with the pages and
					change the copy.
				</Prose>
				<FeatureActions actions={actions} />
			</PanelSection>

			<PanelSection id="auth-protect" title="Protect a page">
				<Prose>
					The route folder is the guard. A route under <InlineCode>_auth-protected</InlineCode>{' '}
					redirects Anons to <InlineCode>/sign-in</InlineCode> and returns them to the page
					afterward.
				</Prose>
				<CodeBlock code={routeGroups} label="Route groups" language="text" />
				<Prose>
					The folder guards the screen, not the data. Every server function that reads private data
					uses <InlineCode>createAuthenticatedServerFn</InlineCode> (which bakes in{' '}
					<InlineCode>requireAuth</InlineCode>) and reads the verified User from the context.
				</Prose>
				<CodeBlock
					code={protectedServerFn}
					label="Protected server function"
					language="typescript"
				/>
				<Prose>
					Inside a protected route, <InlineCode>Route.useRouteContext()</InlineCode> returns{' '}
					<InlineCode>auth</InlineCode>. In a <InlineCode>_auth-dynamic</InlineCode> route it is{' '}
					<InlineCode>null</InlineCode> for Anons. Server functions see both{' '}
					<InlineCode>context.auth</InlineCode> and <InlineCode>context.anon</InlineCode>.
				</Prose>
			</PanelSection>

			<PanelSection id="auth-account" title="Manage the account">
				<Prose>
					Settings covers credentials and sessions. Changes that could lock someone out require
					sudo: a short lease granted when a session is created (password/passcode sign-in, sign-up,
					reactivation, or credential-change reissue) or minted again by re-entering a password or
					verifying an emailed code.
				</Prose>
				<PanelList>
					<PanelRow label="Password">
						Change it in Settings → Access & security. In Settings, setting or changing a password
						signs out other sessions and reissues this device by default; clear the checkbox to keep
						them. The welcome setup drawer omits the checkbox and sends{' '}
						<InlineCode>false</InlineCode>, so it keeps other sessions. It sends a confirmation
						email.
					</PanelRow>
					<PanelRow label="Email">
						Change it in Settings → Profile. Verify a code sent to the new address; the old address
						stops working once the change lands. Other sessions are signed out by default; clear the
						checkbox to keep them, and this device stays signed in either way.
					</PanelRow>
					<PanelRow label="Email recovery">
						The first time you change your email, we send a recovery code to the address you’re
						leaving. If someone changes your email without your permission, open Recover email,
						enter that old address and the code, and sign in again. You can request a new code there
						if you need one. Details in the Auth reference.
					</PanelRow>
					<PanelRow label="Sessions">
						Settings → Access & security lists active sessions with device and location. Sign out
						this device or all devices.
					</PanelRow>
					<PanelRow label="Removal">
						Settings → Access & security removes the account immediately and signs out every device.
						The current address and, when it is live, the recovery anchor get a restore grant; the
						account can be reactivated for {RESTORE_WINDOW} after removal with the reactivation
						code. The notice carries the code and a full typed{' '}
						<InlineCode>APP_URL/reactivate-account/&lt;grant-id&gt;</InlineCode> address.
					</PanelRow>
					<PanelRow label="Account reactivation">
						Open the removal notice’s address and enter the {RESTORE_CODE_LENGTH}-digit code. The
						page never asks for or shows the email. The account is passwordless and reactivation
						signs you in; only a rare session-generation race leaves it restored without a session.
						Details in the Auth reference.
					</PanelRow>
				</PanelList>
			</PanelSection>

			<div className="mt-10 border-t pt-6">
				<p className="text-base font-medium">Full reference</p>
				<p className="mt-2 text-base leading-relaxed text-muted-foreground">
					See the <PanelLink panel="auth">Auth reference</PanelLink> for the identity model, token
					rotation, sudo, and every flow.
				</p>
			</div>

			<PanelSection id="auth-extend" title="Extension prompts" className="border-t pt-6">
				<PromptBlock title="Add Google OAuth" prompt={googlePrompt} />
				<PromptBlock title="Add passkeys" prompt={passkeyPrompt} />
				<PromptBlock title="Add TOTP two-factor" prompt={totpPrompt} />
			</PanelSection>
		</FeatureShell>
	)
}
