import type {FieldWithValue} from '@tanstack/react-form'
import {REGEXP_ONLY_DIGITS} from 'input-otp'

import {Field, FieldDescription, FieldLabel} from '#/components/ui/field.tsx'
import {InputOTP, InputOTPGroup, InputOTPSlot} from '#/components/ui/input-otp.tsx'

import {FormError} from './form-error.tsx'

export function OtpField({
	field,
	formId,
	length,
	label,
	description,
	onComplete,
}: {
	field: FieldWithValue<string>
	/** Stable form slug; prefixes the DOM id, not the submitted field name */
	formId: string
	/** Digits accepted by the code field and rendered as slots */
	length: number
	label: string
	description?: string
	onComplete?: (...args: any[]) => void
}) {
	const isInvalid = field.meta.isTouched && !field.meta.isValid
	const id = `${formId}-${field.name}`
	const descriptionId = `${id}-description`
	const errorId = `${id}-error`

	const describedBy =
		[...(description ? [descriptionId] : []), ...(isInvalid ? [errorId] : [])].join(' ') ||
		undefined

	return (
		<Field data-invalid={isInvalid}>
			<FieldLabel htmlFor={id}>{label}</FieldLabel>

			{/* Controlled so resetting the form after a resend clears the visible cells. */}
			<InputOTP
				id={id}
				name={field.name}
				value={field.value}
				maxLength={length}
				pattern={REGEXP_ONLY_DIGITS}
				onChange={field.handleChange}
				onComplete={onComplete}
				aria-invalid={isInvalid}
				aria-describedby={describedBy}
				required
				placeholder={'0'.repeat(length)}
				containerClassName="w-full"
			>
				<InputOTPGroup className="w-full">
					{Array.from({length}, (_, index) => (
						<InputOTPSlot
							key={index}
							index={index}
							className="h-10 min-w-0 flex-1 text-xl sm:h-12 sm:text-2xl"
						/>
					))}
				</InputOTPGroup>
			</InputOTP>

			{description && <FieldDescription id={descriptionId}>{description}</FieldDescription>}

			{isInvalid && <FormError id={errorId} errors={field.errors} align="center" />}
		</Field>
	)
}
