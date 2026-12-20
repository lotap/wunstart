import {useSelector} from '@tanstack/react-form'
import {useMutation, useQueryClient} from '@tanstack/react-query'
import {useServerFn} from '@tanstack/react-start'
import {Result, Schema} from 'effect'
import {useState} from 'react'

import {clearIdentityCache} from '#/components/auth/identity-cache.ts'
import {RecoveryCodeResendButton} from '#/components/auth/recovery-code-resend-button.tsx'
import {SLOW_AUTH_REQUEST_NOTICE} from '#/components/auth/slow-auth-request-notice.ts'
import {RouterButton} from '#/components/global/router-button.tsx'
import {FieldGroup} from '#/components/ui/field.tsx'
import {
	RECOVERY_CODE_EXPIRATION,
	RECOVERY_CODE_LENGTH,
	RECOVERY_RESEND_FLOOR,
} from '#/db/models/email-change-recoveries/consts.ts'
import {useConfiguredAppForm, validateAfterFirstSubmit} from '#/hooks/use-app-form.ts'
import {EmailChangeRecoveryCredentials} from '#/isomorphic/validations/auth.ts'
import {Email, RecoveryCode} from '#/isomorphic/validators.ts'
import {handleRecoverEmailChange} from '#/server-fns/handle-recover-email-change.ts'
import {handleResendEmailChangeRecovery} from '#/server-fns/handle-resend-email-change-recovery.ts'

import {useRecoveredHeadingFocus} from '../-hooks/use-recovered-heading-focus.ts'

export function RecoverEmailPage() {
	const handleRecoverEmailChangeFn = useServerFn(handleRecoverEmailChange)
	const handleResendEmailChangeRecoveryFn = useServerFn(handleResendEmailChangeRecovery)
	const queryClient = useQueryClient()

	const [recovered, setRecovered] = useState<{
		email: string
		passwordRemoved: boolean
	} | null>(null)

	const [resendEmailError, setResendEmailError] = useState<string | null>(null)

	const headingRef = useRecoveredHeadingFocus(recovered !== null)

	const form = useConfiguredAppForm({
		defaultValues: {email: '', code: ''},
		onSubmitSchema: EmailChangeRecoveryCredentials,
		onSubmitTry: async ({email, code}) => {
			const normalizedEmail = Schema.decodeSync(Email)(email)

			const result = await handleRecoverEmailChangeFn({
				data: {email: normalizedEmail, code},
			})

			clearIdentityCache(queryClient)
			setRecovered({email: normalizedEmail, passwordRemoved: result.passwordRemoved})
		},
	})

	const {mutateAsync: resendEmailChangeRecovery, isPending: resendPending} = useMutation({
		mutationFn: async (sentEmail: string) => {
			await handleResendEmailChangeRecoveryFn({
				data: {email: sentEmail},
			})

			const currentEmail = Schema.decodeResult(Email)(form.state.values.email)

			if (Result.isSuccess(currentEmail) && currentEmail.success === sentEmail) {
				// Reset clears the form-level submit error as well as the rotated code.
				form.reset({email: form.state.values.email, code: ''}, {updateDefaultValues: false})
			}
		},
	})

	const email = useSelector(form.atom, (state) => state.values.email)
	const isSubmitting = useSelector(form.atom, (state) => state.isSubmitting)
	const parsedEmail = Schema.decodeResult(Email)(email)
	const resendResetKey = Result.isSuccess(parsedEmail) ? parsedEmail.success : email

	if (recovered)
		return (
			<div className="mx-auto flex w-full max-w-sm flex-col items-center p-4 text-center">
				<h2
					ref={headingRef}
					tabIndex={-1}
					className="mb-3 font-heading text-4xl font-bold text-primary outline-none"
				>
					Email restored
				</h2>
				<p className="mb-8 text-base leading-relaxed text-muted-foreground">
					Your email is back to <strong className="dark:font-semibold">{recovered.email}</strong>.{' '}
					{recovered.passwordRemoved
						? 'We signed you out everywhere and removed your password. Sign in, then set a new password.'
						: 'We signed you out everywhere. Sign in to continue.'}
				</p>
				<RouterButton to="/sign-in">Go to sign in</RouterButton>
			</div>
		)

	return (
		<div className="mx-auto flex w-full max-w-sm flex-col items-center p-4">
			<div className="mb-10 text-center">
				<h2 className="font-heading text-4xl font-bold text-primary">Recover your email</h2>
			</div>

			<form.AppForm>
				<form
					className="w-full"
					aria-label="Recover your email"
					noValidate
					onSubmit={(e) => {
						e.preventDefault()
						e.stopPropagation()

						if (resendPending) return

						void form.handleSubmit()
					}}
					action="#"
				>
					<FieldGroup>
						<form.Field
							name="email"
							listeners={[
								{
									triggers: ['change'],
									run: () => setResendEmailError(null),
								},
							]}
							validators={[validateAfterFirstSubmit(Schema.toStandardSchemaV1(Email))]}
						>
							{(field) => (
								<field.EmailField formId="recover-email" externalError={resendEmailError} />
							)}
						</form.Field>

						<form.Field
							name="code"
							validators={[validateAfterFirstSubmit(Schema.toStandardSchemaV1(RecoveryCode))]}
						>
							{(field) => (
								<field.OtpField
									formId="recover-email"
									length={RECOVERY_CODE_LENGTH}
									label="Recovery code"
									description={`Codes expire within ${RECOVERY_CODE_EXPIRATION}.`}
									onComplete={() => {
										if (!resendPending) void form.handleSubmit()
									}}
								/>
							)}
						</form.Field>

						<RecoveryCodeResendButton
							key={resendResetKey}
							disabled={isSubmitting || email.length === 0}
							pending={resendPending}
							notice={`If we can send a code to that address, it’s on its way. If it doesn’t arrive, wait ${RECOVERY_RESEND_FLOOR} and try again.`}
							onResend={async () => {
								if (Result.isFailure(parsedEmail)) {
									setResendEmailError(parsedEmail.failure.message)

									return false
								}

								setResendEmailError(null)
								await resendEmailChangeRecovery(parsedEmail.success)

								return true
							}}
						/>

						<form.OnSubmitErrors />

						<form.SubmitButton
							buttonProps={{disabled: resendPending}}
							label="Restore email"
							labelWhileSubmitting="Restoring"
							submittingNotice={SLOW_AUTH_REQUEST_NOTICE}
						/>
					</FieldGroup>
				</form>
			</form.AppForm>
		</div>
	)
}
