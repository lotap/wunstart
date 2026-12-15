import type {FieldWithValue} from '@tanstack/react-form'
import {useQueryClient} from '@tanstack/react-query'
import {useRouter} from '@tanstack/react-router'
import {useServerFn} from '@tanstack/react-start'
import {Schema} from 'effect'
import {REGEXP_ONLY_DIGITS} from 'input-otp'
import {RotateCw} from 'lucide-react'
import {useEffect, useRef, useState, type ReactNode} from 'react'

import {clearIdentityCache} from '#/components/auth/identity-cache.ts'
import {SLOW_AUTH_REQUEST_NOTICE} from '#/components/auth/slow-auth-request-notice.ts'
import {FormError} from '#/components/form-fields/form-error.tsx'
import {PendingActionButton} from '#/components/global/pending-action-button.tsx'
import {RouterButton} from '#/components/global/router-button.tsx'
import {Field, FieldDescription, FieldGroup, FieldLabel} from '#/components/ui/field.tsx'
import {InputOTP, InputOTPGroup, InputOTPSlot} from '#/components/ui/input-otp.tsx'
import {toast} from '#/components/ui/toast.tsx'
import {
	RESTORE_CODE_EXPIRATION,
	RESTORE_RESEND_FLOOR,
} from '#/db/models/user-restore-grants/consts.ts'
import {useConfiguredAppForm, validateAfterFirstSubmit} from '#/hooks/use-app-form.ts'
import {RestoreUserCredentials} from '#/isomorphic/validations/auth.ts'
import {RecoveryCode} from '#/isomorphic/validators.ts'
import {handleResendRestoreCode} from '#/server-fns/handle-resend-restore-code.ts'
import {handleRestoreUser} from '#/server-fns/handle-restore-user.ts'

const bannedDateFormatter = new Intl.DateTimeFormat(undefined, {
	dateStyle: 'long',
	timeStyle: 'short',
})

type TerminalState = {
	kind: 'link_expired' | 'already_restored'
	message: string
}

function RestoreCodeField({
	field,
	onComplete,
}: {
	field: FieldWithValue<string>
	onComplete: () => void
}) {
	const isInvalid = field.meta.isTouched && !field.meta.isValid
	const id = 'restore-user-code'
	const descriptionId = `${id}-description`
	const errorId = `${id}-error`

	return (
		<Field data-invalid={isInvalid}>
			<FieldLabel htmlFor={id}>Reactivation code</FieldLabel>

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
				The code expires after {RESTORE_CODE_EXPIRATION}.
			</FieldDescription>

			{isInvalid && <FormError id={errorId} errors={field.errors} align="center" />}
		</Field>
	)
}

/**
 * Terminal-state heading. Focuses on mount so keyboard and screen-reader users
 * land on the outcome rather than the dropped submit button.
 */
function TerminalHeading({children}: {children: ReactNode}) {
	const headingRef = useRef<HTMLHeadingElement>(null)

	useEffect(() => {
		headingRef.current?.focus()
	}, [])

	return (
		<h2
			ref={headingRef}
			tabIndex={-1}
			className="mb-3 font-heading text-4xl font-bold text-primary outline-none"
		>
			{children}
		</h2>
	)
}

function RestoredState({bannedUntil}: {bannedUntil: Date | null}) {
	return (
		<div className="mx-auto flex w-full max-w-sm flex-col items-center p-4 text-center">
			<TerminalHeading>Account reactivated</TerminalHeading>
			<p className="mb-8 text-base leading-relaxed text-muted-foreground">
				{bannedUntil
					? `Your account is back, but access is paused until ${bannedDateFormatter.format(bannedUntil)} because of a security restriction. Try signing in after that.`
					: 'Your account is back. Sign in to continue; you can set a password from Settings.'}
			</p>
			<RouterButton to="/sign-in">Go to sign in</RouterButton>
		</div>
	)
}

function TerminalStateView({state}: {state: TerminalState}) {
	const isExpired = state.kind === 'link_expired'

	return (
		<div className="mx-auto flex w-full max-w-sm flex-col items-center p-4 text-center">
			<TerminalHeading>
				{isExpired ? 'This reactivation link has expired' : 'Account already reactivated'}
			</TerminalHeading>
			<p className="mb-8 text-base leading-relaxed text-muted-foreground">{state.message}</p>
			<RouterButton to={isExpired ? '/' : '/sign-in'}>
				{isExpired ? 'Back to home' : 'Go to sign in'}
			</RouterButton>
		</div>
	)
}

export function RestoreUserPage({grantId}: {grantId: string}) {
	const handleRestoreUserFn = useServerFn(handleRestoreUser)
	const handleResendRestoreCodeFn = useServerFn(handleResendRestoreCode)
	const router = useRouter()
	const queryClient = useQueryClient()

	const [terminal, setTerminal] = useState<TerminalState | null>(null)
	const [bannedUntil, setBannedUntil] = useState<Date | null>(null)
	const [restoredWithoutSession, setRestoredWithoutSession] = useState(false)
	const [resendIsPending, setResendIsPending] = useState(false)
	const [resendMessage, setResendMessage] = useState<string | null>(null)

	const form = useConfiguredAppForm({
		defaultValues: {grantId, code: ''},
		onSubmitSchema: RestoreUserCredentials,
		onSubmitTry: async ({code}) => {
			const result = await handleRestoreUserFn({
				data: {grantId, code},
			})

			if (result.outcome === 'link_expired' || result.outcome === 'already_restored') {
				setTerminal({kind: result.outcome, message: result.message})

				return
			}

			if (result.bannedUntil) {
				setBannedUntil(result.bannedUntil)

				return
			}

			if (!result.signedIn) {
				setRestoredWithoutSession(true)

				return
			}

			clearIdentityCache(queryClient)
			await router.navigate({to: '/', replace: true})
			await router.invalidate()
			toast.add({
				title: 'Account reactivated',
				description: 'Set a new password from the settings page.',
				type: 'success',
				timeout: 0,
			})
		},
	})

	if (terminal) return <TerminalStateView state={terminal} />

	if (bannedUntil || restoredWithoutSession) return <RestoredState bannedUntil={bannedUntil} />

	return (
		<div className="mx-auto flex w-full max-w-sm flex-col items-center p-4">
			<div className="mb-10 text-center">
				<h2 className="font-heading text-4xl font-bold text-primary">Reactivate your account</h2>
			</div>

			<form.AppForm>
				<form
					className="w-full"
					aria-label="Reactivate your account"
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
							name="code"
							validators={[validateAfterFirstSubmit(Schema.toStandardSchemaV1(RecoveryCode))]}
						>
							{(field) => (
								<RestoreCodeField field={field} onComplete={() => void form.handleSubmit()} />
							)}
						</form.Field>

						<PendingActionButton
							variant="outline"
							size="sm"
							className="w-fit! self-center text-muted-foreground"
							pending={resendIsPending}
							pendingNotice={SLOW_AUTH_REQUEST_NOTICE}
							noticeClassName="text-center"
							onClick={async () => {
								setResendMessage(null)
								setResendIsPending(true)

								try {
									await handleResendRestoreCodeFn({data: {grantId}})
									// A resend rotates the code; clear typed digits so the user starts clean.
									form.resetField('code')
									setResendMessage(
										`If this link can still be used, a new code is on its way. Wait ${RESTORE_RESEND_FLOOR} before requesting another.`,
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
							label="Continue"
							labelWhileSubmitting="Restoring"
							submittingNotice={SLOW_AUTH_REQUEST_NOTICE}
						/>
					</FieldGroup>
				</form>
			</form.AppForm>
		</div>
	)
}
