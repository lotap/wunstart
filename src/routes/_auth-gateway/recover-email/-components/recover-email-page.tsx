import type {FieldWithValue} from '@tanstack/react-form'
import {useSelector} from '@tanstack/react-form'
import {useServerFn} from '@tanstack/react-start'
import {Schema} from 'effect'
import {REGEXP_ONLY_DIGITS} from 'input-otp'
import {RotateCw} from 'lucide-react'
import {useEffect, useRef, useState} from 'react'

import {SLOW_AUTH_REQUEST_NOTICE} from '#/components/auth/slow-auth-request-notice.ts'
import {FormError} from '#/components/form-fields/form-error.tsx'
import {PendingActionButton} from '#/components/global/pending-action-button.tsx'
import {RouterButton} from '#/components/global/router-button.tsx'
import {Field, FieldDescription, FieldGroup, FieldLabel} from '#/components/ui/field.tsx'
import {InputOTP, InputOTPGroup, InputOTPSlot} from '#/components/ui/input-otp.tsx'
import {toast} from '#/components/ui/toast.tsx'
import {
	RECOVERY_CODE_EXPIRATION,
	RECOVERY_RESEND_FLOOR,
} from '#/db/models/email-change-recoveries/consts.ts'
import {useConfiguredAppForm, validateAfterFirstSubmit} from '#/hooks/use-app-form.ts'
import {EmailChangeRecoveryCredentials} from '#/isomorphic/validations/auth.ts'
import {Email, RecoveryCode} from '#/isomorphic/validators.ts'
import {handleRecoverEmailChange} from '#/server-fns/handle-recover-email-change.ts'
import {handleResendEmailChangeRecovery} from '#/server-fns/handle-resend-email-change-recovery.ts'

function RecoveryCodeField({
	field,
	onComplete,
}: {
	field: FieldWithValue<string>
	onComplete: () => void
}) {
	const isInvalid = field.meta.isTouched && !field.meta.isValid
	const id = 'recover-email-code'
	const descriptionId = `${id}-description`
	const errorId = `${id}-error`

	return (
		<Field data-invalid={isInvalid}>
			<FieldLabel htmlFor={id}>Recovery code</FieldLabel>

			{/* Controlled so resetting the form after a resend clears the visible cells. */}
			<InputOTP
				id={id}
				name={field.name}
				value={field.value}
				maxLength={8}
				pattern={REGEXP_ONLY_DIGITS}
				onChange={field.handleChange}
				onComplete={onComplete}
				aria-invalid={isInvalid}
				aria-describedby={isInvalid ? `${descriptionId} ${errorId}` : descriptionId}
				required
				placeholder="00000000"
				containerClassName="w-full"
			>
				<InputOTPGroup className="w-full">
					{Array.from({length: 8}, (_, index) => (
						<InputOTPSlot
							key={index}
							index={index}
							className="h-10 min-w-0 flex-1 text-xl sm:h-12 sm:text-2xl"
						/>
					))}
				</InputOTPGroup>
			</InputOTP>

			<FieldDescription id={descriptionId}>
				Codes expire after {RECOVERY_CODE_EXPIRATION}.
			</FieldDescription>

			{isInvalid && <FormError id={errorId} errors={field.errors} align="center" />}
		</Field>
	)
}

export function RecoverEmailPage() {
	const handleRecoverEmailChangeFn = useServerFn(handleRecoverEmailChange)
	const handleResendEmailChangeRecoveryFn = useServerFn(handleResendEmailChangeRecovery)

	const [recovered, setRecovered] = useState<{
		email: string
		passwordRemoved: boolean
	} | null>(null)

	const [resendIsPending, setResendIsPending] = useState(false)
	const [resendMessage, setResendMessage] = useState<string | null>(null)

	const headingRef = useRef<HTMLHeadingElement>(null)

	// Submitting replaces the form with the outcome; move focus to the heading
	// so keyboard and screen-reader users are not left on a removed control.
	useEffect(() => {
		if (recovered) headingRef.current?.focus()
	}, [recovered])

	const form = useConfiguredAppForm({
		defaultValues: {email: '', code: ''},
		onSubmitSchema: EmailChangeRecoveryCredentials,
		onSubmitTry: async ({email, code}) => {
			const result = await handleRecoverEmailChangeFn({data: {email, code}})
			setRecovered({email, passwordRemoved: result.passwordRemoved})
		},
	})

	const email = useSelector(form.atom, (state) => state.values.email)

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
						void form.handleSubmit()
					}}
					action="#"
				>
					<FieldGroup>
						<form.Field
							name="email"
							validators={[validateAfterFirstSubmit(Schema.toStandardSchemaV1(Email))]}
						>
							{(field) => <field.EmailField formId="recover-email" />}
						</form.Field>

						<form.Field
							name="code"
							validators={[validateAfterFirstSubmit(Schema.toStandardSchemaV1(RecoveryCode))]}
						>
							{(field) => (
								<RecoveryCodeField field={field} onComplete={() => void form.handleSubmit()} />
							)}
						</form.Field>

						<PendingActionButton
							variant="outline"
							size="sm"
							className="w-fit! self-center text-muted-foreground"
							pending={resendIsPending}
							disabled={email.length === 0}
							pendingNotice={SLOW_AUTH_REQUEST_NOTICE}
							noticeClassName="text-center"
							onClick={async () => {
								setResendMessage(null)
								setResendIsPending(true)

								try {
									await handleResendEmailChangeRecoveryFn({data: {email}})
									// A resend rotates the code; clear typed digits so the user starts clean.
									form.resetField('code')
									setResendMessage(
										`If we can send a code to that address, it’s on its way. If it doesn’t arrive, wait ${RECOVERY_RESEND_FLOOR} and try again.`,
									)
									setResendIsPending(false)
								} catch (error) {
									setResendIsPending(false)
									toast.add({
										type: 'error',
										title:
											error instanceof Error
												? error.message
												: 'Something went wrong on our end. Please try again later.',
									})
								}
							}}
						>
							<RotateCw
								data-icon="inline-start"
								className={resendIsPending ? 'animate-spin' : undefined}
							/>
							Send me a new code
						</PendingActionButton>
						{/**
						 * Always mounted, even while empty, so screen readers have a live region
						 * before the notice text is inserted.
						 */}
						<div aria-live="polite" className={resendMessage ? 'block' : 'sr-only'}>
							{resendMessage && <FieldDescription>{resendMessage}</FieldDescription>}
						</div>

						<form.OnSubmitErrors />

						<form.SubmitButton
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
