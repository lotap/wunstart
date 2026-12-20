import {useSelector} from '@tanstack/react-form'
import {useMutation, useQueryClient} from '@tanstack/react-query'
import {useRouter} from '@tanstack/react-router'
import {useServerFn} from '@tanstack/react-start'
import {Result, Schema} from 'effect'
import {useState, type ReactNode} from 'react'

import {clearIdentityCache} from '#/components/auth/identity-cache.ts'
import {RecoveryCodeResendButton} from '#/components/auth/recovery-code-resend-button.tsx'
import {SLOW_AUTH_REQUEST_NOTICE} from '#/components/auth/slow-auth-request-notice.ts'
import {RouterButton} from '#/components/global/router-button.tsx'
import {FieldGroup} from '#/components/ui/field.tsx'
import {toast} from '#/components/ui/toast.tsx'
import {
	RESTORE_CODE_EXPIRATION,
	RESTORE_CODE_LENGTH,
	RESTORE_RESEND_FLOOR,
} from '#/db/models/user-restore-grants/consts.ts'
import {useConfiguredAppForm, validateAfterFirstSubmit} from '#/hooks/use-app-form.ts'
import {RestoreGrantId, RestoreUserCredentials} from '#/isomorphic/validations/auth.ts'
import {RestoreCode} from '#/isomorphic/validators.ts'
import {handleResendRestoreCode} from '#/server-fns/handle-resend-restore-code.ts'
import {handleRestoreUser} from '#/server-fns/handle-restore-user.ts'

import {useOutcomeHeadingFocus} from '../-hooks/use-outcome-heading-focus.ts'

const INVALID_GRANT_MESSAGE = 'Check the email we sent you for the right address.'

const OUTCOME_STATES = {
	grant_expired: {
		heading: 'This reactivation link has expired',
		actionLabel: 'Back to home',
		to: '/',
	},
	already_restored: {
		heading: 'Account already reactivated',
		actionLabel: 'Go to sign in',
		to: '/sign-in',
	},
	invalid_grant: {
		heading: 'This reactivation link is invalid',
		actionLabel: 'Back to home',
		to: '/',
	},
} as const satisfies Record<
	'grant_expired' | 'already_restored' | 'invalid_grant',
	{heading: string; actionLabel: string; to: '/' | '/sign-in'}
>

type OutcomeState = {
	kind: keyof typeof OUTCOME_STATES
	message: string
}

/**
 * Outcome heading. Focuses on mount so keyboard and screen-reader users land on
 * the outcome rather than the dropped submit button.
 */
function OutcomeHeading({children}: {children: ReactNode}) {
	const headingRef = useOutcomeHeadingFocus()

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

function RestoredState() {
	return (
		<div className="mx-auto flex w-full max-w-sm flex-col items-center p-4 text-center">
			<OutcomeHeading>Account reactivated</OutcomeHeading>
			<p className="mb-8 text-base leading-relaxed text-muted-foreground">
				Your account is back. Sign in to continue; you can set a password from Settings.
			</p>
			<RouterButton to="/sign-in">Go to sign in</RouterButton>
		</div>
	)
}

function OutcomeStateView({state}: {state: OutcomeState}) {
	const copy = OUTCOME_STATES[state.kind]

	return (
		<div className="mx-auto flex w-full max-w-sm flex-col items-center p-4 text-center">
			<OutcomeHeading>{copy.heading}</OutcomeHeading>
			<p className="mb-8 text-base leading-relaxed text-muted-foreground">{state.message}</p>
			<RouterButton to={copy.to}>{copy.actionLabel}</RouterButton>
		</div>
	)
}

export function RestoreUserPage({grantId}: {grantId: string}) {
	const handleRestoreUserFn = useServerFn(handleRestoreUser)
	const handleResendRestoreCodeFn = useServerFn(handleResendRestoreCode)
	const router = useRouter()
	const queryClient = useQueryClient()

	const [outcome, setOutcome] = useState<OutcomeState | null>(() =>
		Result.isFailure(Schema.decodeResult(RestoreGrantId)(grantId))
			? {kind: 'invalid_grant', message: INVALID_GRANT_MESSAGE}
			: null,
	)

	const [restoredWithoutSession, setRestoredWithoutSession] = useState(false)

	const form = useConfiguredAppForm({
		defaultValues: {grantId, code: ''},
		onSubmitSchema: RestoreUserCredentials,
		onSubmitTry: async ({code}) => {
			const result = await handleRestoreUserFn({
				data: {grantId, code},
			})

			if (result.outcome === 'grant_expired' || result.outcome === 'already_restored') {
				setOutcome({kind: result.outcome, message: result.message})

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

	const {mutateAsync: resendRestoreCode, isPending: resendPending} = useMutation({
		mutationFn: async () => {
			await handleResendRestoreCodeFn({data: {grantId}})
			// Reset clears the form-level submit error as well as the rotated code.
			form.reset({grantId, code: ''}, {updateDefaultValues: false})
		},
	})

	const isSubmitting = useSelector(form.atom, (state) => state.isSubmitting)

	if (outcome) return <OutcomeStateView state={outcome} />

	if (restoredWithoutSession) return <RestoredState />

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

						if (resendPending) return

						void form.handleSubmit()
					}}
					action="#"
				>
					<FieldGroup>
						<form.Field
							name="code"
							validators={[validateAfterFirstSubmit(Schema.toStandardSchemaV1(RestoreCode))]}
						>
							{(field) => (
								<field.OtpField
									formId="restore-user"
									length={RESTORE_CODE_LENGTH}
									label="Reactivation code"
									description={`The code expires within ${RESTORE_CODE_EXPIRATION}.`}
									onComplete={() => {
										if (!resendPending) void form.handleSubmit()
									}}
								/>
							)}
						</form.Field>

						<RecoveryCodeResendButton
							disabled={isSubmitting}
							pending={resendPending}
							notice={`If this link can still be used, a new code is on its way. Wait ${RESTORE_RESEND_FLOOR} before requesting another.`}
							onResend={async () => {
								if (Result.isFailure(Schema.decodeResult(RestoreGrantId)(grantId))) {
									setOutcome({kind: 'invalid_grant', message: INVALID_GRANT_MESSAGE})

									return false
								}

								await resendRestoreCode()

								return true
							}}
						/>

						<form.OnSubmitErrors />

						<form.SubmitButton
							buttonProps={{disabled: resendPending}}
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
