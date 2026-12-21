import {Drawer as DrawerPrimitive} from '@base-ui/react/drawer'
import {queryOptions, useQuery, useQueryClient} from '@tanstack/react-query'
import {useServerFn} from '@tanstack/react-start'
import {Schema} from 'effect'
import {Edit} from 'lucide-react'
import {useEffect, useState} from 'react'

import {Button} from '#/components/ui/button.tsx'
import {Checkbox} from '#/components/ui/checkbox.tsx'
import {
	Drawer,
	DrawerClose,
	DrawerContent,
	DrawerFooter,
	DrawerHeader,
	DrawerTitle,
	DrawerTrigger,
} from '#/components/ui/drawer.tsx'
import {
	Field,
	FieldContent,
	FieldDescription,
	FieldGroup,
	FieldLabel,
} from '#/components/ui/field.tsx'
import {toast} from '#/components/ui/toast.tsx'
import {useHasSudo} from '#/contexts/has-sudo.tsx'
import {RECOVERY_WINDOW} from '#/db/models/email-change-recoveries/consts.ts'
import {useConfiguredAppForm, validateAfterFirstSubmit} from '#/hooks/use-app-form.ts'
import {maskEmail} from '#/isomorphic/mask-email.ts'
import {EmailCredentials, EmailPasscodeCredentials} from '#/isomorphic/validations/auth.ts'
import {Email} from '#/isomorphic/validators.ts'
import {handleEmailChange} from '#/server-fns/handle-email-change.ts'
import {handleEmailRequestPasscodeForEmailChange} from '#/server-fns/handle-email-request-passcode-for-email-change.ts'
import {handleGetUserEmail} from '#/server-fns/handle-get-user-email.ts'
import {handleGetUserProfile} from '#/server-fns/handle-get-user-profile.ts'
import {handleSessionsAndClearDeadSession} from '#/server-fns/handle-sessions-and-clear-dead-session.ts'

import {useDeadSessionRecovery, usePasscodeRequestMutation} from './_hooks.ts'
import {PasscodeForm} from './_passcode-form.tsx'
import {SudoGate} from './_sudo-gate.tsx'
import {passcodeRequestQueryOptions} from './_utils.ts'
import {
	notifyOtherTabsSameUserUpdate,
	sessionsQueryOptions,
	userEmailQueryKey,
	userProfileQueryOptions,
} from './identity-cache.ts'
import {clearLastUsedEmail} from './last-used-email.ts'
import {SLOW_AUTH_REQUEST_NOTICE} from './slow-auth-request-notice.ts'

function NewEmailForm({onCodeSent}: {onCodeSent: (email: string) => void}) {
	const handleEmailRequestPasscodeForEmailChangeFn = useServerFn(
		handleEmailRequestPasscodeForEmailChange,
	)

	const recoverDeadSession = useDeadSessionRecovery()

	const form = useConfiguredAppForm({
		defaultValues: {
			email: '',
		},
		onSubmitSchema: EmailCredentials,
		onSubmitTry: async ({email}) => {
			try {
				await handleEmailRequestPasscodeForEmailChangeFn({data: {email}})
				onCodeSent(email)
			} catch (error) {
				recoverDeadSession(error)
				throw error
			}
		},
	})

	return (
		<form.AppForm>
			<div className="w-full max-w-sm">
				<div className="mb-3">Enter your new email address</div>

				<form
					className="w-full max-w-sm"
					aria-label="Change email"
					noValidate
					onSubmit={(e) => {
						e.preventDefault()
						e.stopPropagation()
						void form.handleSubmit()
					}}
					action="#"
				>
					<FieldGroup>
						<FieldGroup>
							<form.Field
								name="email"
								validators={[validateAfterFirstSubmit(Schema.toStandardSchemaV1(Email))]}
							>
								{(field) => <field.EmailField formId="email-change" />}
							</form.Field>

							<form.OnSubmitErrors />

							<form.SubmitButton
								label="Send code"
								labelWhileSubmitting="Sending"
								submittingNotice={SLOW_AUTH_REQUEST_NOTICE}
							/>
						</FieldGroup>
					</FieldGroup>
				</form>
			</div>
		</form.AppForm>
	)
}

function SignOutOtherSessionsField({
	checked,
	onCheckedChange,
}: {
	checked: boolean
	onCheckedChange: (checked: boolean) => void
}) {
	return (
		<Field orientation="horizontal">
			<Checkbox
				className="cursor-pointer"
				id="email-change-sign-out-other-sessions"
				checked={checked}
				onCheckedChange={onCheckedChange}
			/>
			<FieldContent>
				<FieldLabel className="cursor-pointer" htmlFor="email-change-sign-out-other-sessions">
					Sign out of other sessions
				</FieldLabel>
				<FieldDescription>
					Other devices will need to sign in again. This device stays signed in.
				</FieldDescription>
			</FieldContent>
		</Field>
	)
}

function VerifyNewEmailForm({
	newEmail,
	closeEmailChangeDrawer,
}: {
	newEmail: string
	closeEmailChangeDrawer?: () => void
}) {
	const handleEmailRequestPasscodeForEmailChangeFn = useServerFn(
		handleEmailRequestPasscodeForEmailChange,
	)

	const handleEmailChangeFn = useServerFn(handleEmailChange)
	const handleGetUserProfileFn = useServerFn(handleGetUserProfile)
	const handleSessionsFn = useServerFn(handleSessionsAndClearDeadSession)

	const {setSudoExpiresAt} = useHasSudo()

	const queryClient = useQueryClient()

	const recoverDeadSession = useDeadSessionRecovery()

	const [signOutOtherSessions, setSignOutOtherSessions] = useState(true)

	const requestServerFn = () =>
		handleEmailRequestPasscodeForEmailChangeFn({data: {email: newEmail}})

	const _passcodeRequestQueryOptions = passcodeRequestQueryOptions({
		serverFn: requestServerFn,
		email: newEmail,
		intent: 'email-change',
	})

	const {mutatePasscodeRequest, passcodeRequestIsPending} = usePasscodeRequestMutation({
		serverFn: requestServerFn,
		invalidationKey: _passcodeRequestQueryOptions.queryKey,
	})

	return (
		<div className="w-full max-w-sm">
			<div className="mb-3 text-center">
				We sent a code or account notice to{' '}
				<strong className="dark:font-semibold">{newEmail}</strong>.
			</div>

			<PasscodeForm
				onSubmitSchema={EmailPasscodeCredentials}
				onSubmitTry={async ({passcode}) => {
					try {
						const result = await handleEmailChangeFn({
							data: {email: newEmail, passcode, signOutOtherSessions},
						})

						if (result.sudoExpiresAt) setSudoExpiresAt(result.sudoExpiresAt)

						clearLastUsedEmail(queryClient)
						void queryClient.resetQueries({queryKey: userEmailQueryKey})
						notifyOtherTabsSameUserUpdate()

						await Promise.all([
							queryClient.invalidateQueries({
								queryKey: userProfileQueryOptions({serverFn: handleGetUserProfileFn}).queryKey,
							}),
							queryClient.invalidateQueries({
								queryKey: sessionsQueryOptions({serverFn: handleSessionsFn}).queryKey,
							}),
						])

						if (closeEmailChangeDrawer) closeEmailChangeDrawer()

						const messages = [`Correspondence will be sent to ${maskEmail(newEmail)}.`]

						if (result.signOutOtherSessions) messages.push('Other sessions were signed out.')

						toast.add({
							type: 'success',
							title: 'Email updated',
							description: messages.join(' '),
						})
					} catch (error) {
						recoverDeadSession(error)
						throw error
					}
				}}
				email={newEmail}
				passcodeRequestQueryOptions={_passcodeRequestQueryOptions}
				mutatePasscodeRequest={mutatePasscodeRequest}
				mutatePasscodeRequestIsPending={passcodeRequestIsPending}
			>
				<SignOutOtherSessionsField
					checked={signOutOtherSessions}
					onCheckedChange={setSignOutOtherSessions}
				/>
			</PasscodeForm>
		</div>
	)
}

/**
 * The full email address, sudo-gated. Never shares the profile cache key, and
 * the caller must enable it only under sudo and reset it when sudo lapses — a
 * stale full address in cache would defeat the profile masking. Its query key
 * lives in `identity-cache` so other tabs can reset it after a same-user update
 */
const userEmailQueryOptions = ({
	serverFn,
}: {
	serverFn: ReturnType<typeof useServerFn<typeof handleGetUserEmail>>
}) =>
	queryOptions({
		queryKey: userEmailQueryKey,
		queryFn: () => serverFn(),
	})

export function ChangeEmailForm({closeEmailChangeDrawer}: {closeEmailChangeDrawer?: () => void}) {
	const handleGetUserEmailFn = useServerFn(handleGetUserEmail)

	const queryClient = useQueryClient()

	const {hasSudo} = useHasSudo()

	/**
	 * The only privileged path to the full address, fetched only under sudo.
	 * The profile endpoint carries just the masked form
	 */
	const {data: userEmail} = useQuery({
		...userEmailQueryOptions({serverFn: handleGetUserEmailFn}),
		enabled: hasSudo,
	})

	useEffect(() => {
		/**
		 * Reset the privileged address the moment sudo lapses so it never lingers
		 * in cache; resetting notifies a mounted observer, unlike cache removal.
		 */
		if (!hasSudo)
			void queryClient.resetQueries({
				queryKey: userEmailQueryOptions({serverFn: handleGetUserEmailFn}).queryKey,
			})
	}, [hasSudo, queryClient, handleGetUserEmailFn])

	const [newEmail, setNewEmail] = useState<string | null>(null)

	return (
		<SudoGate
			text="You must reverify your account before you can change your email"
			closeCallerDrawer={closeEmailChangeDrawer}
		>
			{newEmail ? (
				<VerifyNewEmailForm newEmail={newEmail} closeEmailChangeDrawer={closeEmailChangeDrawer} />
			) : (
				<>
					{userEmail?.email && (
						<p className="mb-6 text-center text-muted-foreground">
							<strong className="text-xl dark:font-semibold">{userEmail.email}</strong>
						</p>
					)}
					<p className="mb-8 w-full max-w-sm text-sm leading-relaxed text-muted-foreground">
						We’ll send a code to the new address to verify it. The first time you change your email,
						we’ll also send a recovery code to the address you’re leaving, so you can undo the
						change for {RECOVERY_WINDOW}. Other devices are signed out by default.
					</p>
					<NewEmailForm onCodeSent={setNewEmail} />
				</>
			)}
		</SudoGate>
	)
}

export function EmailChangeDrawer({triggerClassName}: {triggerClassName?: string}) {
	const [open, setOpen] = useState(false)

	return (
		<Drawer showSwipeHandle open={open} onOpenChange={setOpen}>
			<DrawerTrigger
				render={
					<Button
						size="icon-sm"
						variant="secondary"
						className={triggerClassName}
						aria-label="Change email"
					/>
				}
			>
				<Edit aria-hidden="true" />
			</DrawerTrigger>
			<DrawerPrimitive.VirtualKeyboardProvider>
				<DrawerContent className="min-h-2/3">
					<DrawerHeader>
						<DrawerTitle className="text-4xl font-bold">Update your email</DrawerTitle>
					</DrawerHeader>
					<div className="flex min-h-0 grow flex-col items-center justify-start overflow-y-auto p-4">
						<ChangeEmailForm
							closeEmailChangeDrawer={() => {
								setOpen(false)
							}}
						/>
					</div>
					<DrawerFooter>
						<DrawerClose
							render={<Button variant="ghost" size="sm" className="text-muted-foreground" />}
						>
							Cancel
						</DrawerClose>
					</DrawerFooter>
				</DrawerContent>
			</DrawerPrimitive.VirtualKeyboardProvider>
		</Drawer>
	)
}
