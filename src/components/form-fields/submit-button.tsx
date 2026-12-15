import {
	PendingActionButton,
	type PendingNoticeConfig,
} from '#/components/global/pending-action-button.tsx'
import type {ButtonProps} from '#/components/ui/button.tsx'
import {Field} from '#/components/ui/field.tsx'
import {Spinner} from '#/components/ui/spinner.tsx'
import {useFormContext} from '#/hooks/use-app-form.ts'

export function SubmitButton({
	label = 'Submit',
	changeLabelWhileSubmitting = true,
	labelWhileSubmitting = 'Submitting',
	buttonProps = {},
	submittingNotice,
}: {
	label?: string
	changeLabelWhileSubmitting?: boolean
	labelWhileSubmitting?: string
	buttonProps?: ButtonProps
	submittingNotice?: PendingNoticeConfig
}) {
	const form = useFormContext()
	const {disabled, ...restButtonProps} = buttonProps

	return (
		<form.Subscribe selector={(state) => state.isSubmitting}>
			{(isSubmitting) => (
				<Field>
					<PendingActionButton
						size="lg"
						className="w-full font-bold"
						{...restButtonProps}
						type="submit"
						pending={isSubmitting}
						disabled={disabled}
						pendingNotice={submittingNotice}
					>
						{changeLabelWhileSubmitting && isSubmitting ? labelWhileSubmitting : label}
						{changeLabelWhileSubmitting && isSubmitting && <Spinner data-icon="inline-end" />}
					</PendingActionButton>
				</Field>
			)}
		</form.Subscribe>
	)
}
