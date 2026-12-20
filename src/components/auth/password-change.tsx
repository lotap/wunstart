import {Drawer as DrawerPrimitive} from '@base-ui/react/drawer'
import {useSelector} from '@tanstack/react-form'
import {useQuery, useQueryClient} from '@tanstack/react-query'
import {useServerFn} from '@tanstack/react-start'
import {useEffect, useState} from 'react'

import {Button, type ButtonProps} from '#/components/ui/button.tsx'
import {
	Drawer,
	DrawerClose,
	DrawerContent,
	DrawerDescription,
	DrawerFooter,
	DrawerHeader,
	DrawerTitle,
	DrawerTrigger,
} from '#/components/ui/drawer.tsx'
import {FieldGroup} from '#/components/ui/field.tsx'
import {toast} from '#/components/ui/toast.tsx'
import {useHasSudo} from '#/contexts/has-sudo.tsx'
import {useConfiguredAppForm, validateAfterFirstSubmit} from '#/hooks/use-app-form.ts'
import {checkPasswordStrength, loadZxcvbn} from '#/isomorphic/password-strength.ts'
import {PasswordChangeCredentials} from '#/isomorphic/validations/auth.ts'
import {handleGetUserProfile} from '#/server-fns/handle-get-user-profile.ts'
import {handlePasswordChange} from '#/server-fns/handle-password-change.ts'
import {handleSessionsAndClearDeadSession} from '#/server-fns/handle-sessions-and-clear-dead-session.ts'

import {
	type PasswordStrengthContext,
	useDeadSessionRecovery,
	usePasswordStrength,
} from './_hooks.ts'
import {SudoGate} from './_sudo-gate.tsx'
import {
	notifyOtherTabsSameUserUpdate,
	sessionsQueryOptions,
	userProfileQueryOptions,
} from './identity-cache.ts'
import {SLOW_AUTH_REQUEST_NOTICE} from './slow-auth-request-notice.ts'

export function ChangePasswordForm({
	closePasswordChangeDrawer,
	showSignOutOtherSessions = false,
	showSuccessToast = true,
}: {
	closePasswordChangeDrawer?: () => void
	showSignOutOtherSessions?: boolean
	/** The onboarding drawer closes on success and gives its own completion cue. */
	showSuccessToast?: boolean
}) {
	const handlePasswordChangeFn = useServerFn(handlePasswordChange)

	const {setSudoExpiresAt} = useHasSudo()

	const queryClient = useQueryClient()

	const recoverDeadSession = useDeadSessionRecovery()

	const handleGetUserProfileFn = useServerFn(handleGetUserProfile)
	const handleSessionsFn = useServerFn(handleSessionsAndClearDeadSession)

	const {data: profile} = useQuery(userProfileQueryOptions({serverFn: handleGetUserProfileFn}))

	/**
	 * Client-side identity context for zxcvbn. The profile email is masked, so
	 * this is best-effort only; the server check is authoritative. Add new
	 * non-sensitive profile identity fields here and to `PasswordStrengthContext`
	 */
	const strengthContext = {email: profile?.email} satisfies PasswordStrengthContext

	const strengthUserInputs = Object.values(strengthContext).filter(
		(value): value is string => value !== undefined,
	)

	/**
	 * The zxcvbn dictionaries load lazily on first check, so warm them up while
	 * the user is still typing instead of stalling the first validation
	 */
	useEffect(() => {
		void loadZxcvbn()
	}, [])

	const form = useConfiguredAppForm({
		defaultValues: {
			password: '',
			signOutOtherSessions: showSignOutOtherSessions,
		},
		onSubmitSchema: PasswordChangeCredentials,
		onSubmitTry: async ({password, signOutOtherSessions}) => {
			try {
				const result = await handlePasswordChangeFn({
					data: {password, signOutOtherSessions: showSignOutOtherSessions && signOutOtherSessions},
				})

				if (result.sudoExpiresAt) setSudoExpiresAt(result.sudoExpiresAt)

				notifyOtherTabsSameUserUpdate()

				await Promise.all([
					queryClient.invalidateQueries({
						queryKey: sessionsQueryOptions({serverFn: handleSessionsFn}).queryKey,
					}),
					queryClient.invalidateQueries({
						queryKey: userProfileQueryOptions({serverFn: handleGetUserProfileFn}).queryKey,
					}),
				])

				if (closePasswordChangeDrawer) closePasswordChangeDrawer()

				if (showSuccessToast) {
					const messages = ['Your new password can be used to sign in.']

					if (result.signOutOtherSessions) messages.push('Other sessions were signed out.')

					toast.add({
						type: 'success',
						title: 'Password set',
						description: messages.join(' '),
					})
				}
			} catch (error) {
				recoverDeadSession(error)
				throw error
			}
		},
	})

	const password = useSelector(form.atom, (state) => state.values.password)

	/** One settled zxcvbn result drives both the submit gate and the meter, so they cannot disagree */
	const strength = usePasswordStrength(password, strengthContext)

	return (
		<SudoGate
			text="You must reverify your account before you can change your password"
			closeCallerDrawer={closePasswordChangeDrawer}
		>
			<form.AppForm>
				<div className="w-full max-w-sm">
					<div className="mb-3">Set a new password</div>

					<form
						className="w-full max-w-sm"
						aria-label="Change password"
						noValidate
						onSubmit={(e) => {
							e.preventDefault()
							e.stopPropagation()
							void form.handleSubmit()
						}}
						action="#"
					>
						<FieldGroup>
							<form.Field
								name="password"
								validators={[
									validateAfterFirstSubmit(async ({value}: {value: string}) => {
										/**
										 * Async because the zxcvbn dictionaries lazy-load. The
										 * client context is the masked profile email; the server
										 * checks the real address
										 */
										const {isStrong, message} = await checkPasswordStrength(
											value,
											strengthUserInputs,
										)

										if (isStrong) return undefined

										return message
									}),
								]}
							>
								{(field) => (
									<field.PasswordField
										formId="password-change"
										strength={strength}
										autoComplete="new-password"
									/>
								)}
							</form.Field>

							{showSignOutOtherSessions ? (
								<form.Field name="signOutOtherSessions">
									{(field) => (
										<field.CheckboxField
											label="Sign out of other sessions"
											description="Other devices will need to sign in again. This device stays signed in."
										/>
									)}
								</form.Field>
							) : null}

							<form.OnSubmitErrors />

							{/**
							 * Disabled until the password is strong; a disabled default button
							 * also blocks implicit Enter submits. The validator covers only
							 * the debounce race, and the server re-check stays authoritative.
							 */}
							<form.SubmitButton
								label="Set password"
								labelWhileSubmitting="Updating"
								buttonProps={{disabled: !strength?.isStrong}}
								submittingNotice={SLOW_AUTH_REQUEST_NOTICE}
							/>
						</FieldGroup>
					</form>
				</div>
			</form.AppForm>
		</SudoGate>
	)
}

export function PasswordChangeDrawer({
	triggerClassName,
	triggerVariant = 'outline',
}: {
	triggerClassName?: string
	triggerVariant?: ButtonProps['variant']
}) {
	const [open, setOpen] = useState(false)

	const handleGetUserProfileFn = useServerFn(handleGetUserProfile)
	const {data: profile} = useQuery(userProfileQueryOptions({serverFn: handleGetUserProfileFn}))
	const hasPassword = profile?.hasPassword === true

	return (
		<Drawer showSwipeHandle open={open} onOpenChange={setOpen}>
			<DrawerTrigger render={<Button variant={triggerVariant} className={triggerClassName} />}>
				{hasPassword ? 'Change password' : 'Set password'}
			</DrawerTrigger>
			<DrawerPrimitive.VirtualKeyboardProvider>
				<DrawerContent className="min-h-2/3">
					<DrawerHeader>
						<DrawerTitle className="text-4xl font-bold">
							{hasPassword ? 'Update your password' : 'Set your password'}
						</DrawerTitle>
						<DrawerDescription>Changes will take effect immediately</DrawerDescription>
					</DrawerHeader>
					<div className="flex grow flex-col items-center justify-center p-4">
						<ChangePasswordForm
							showSignOutOtherSessions
							closePasswordChangeDrawer={() => {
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
