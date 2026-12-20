import {cva} from 'class-variance-authority'
import {RotateCw} from 'lucide-react'
import {useState} from 'react'

import {PendingActionButton} from '#/components/global/pending-action-button.tsx'
import {FieldDescription} from '#/components/ui/field.tsx'
import {toast} from '#/components/ui/toast.tsx'

import {SLOW_AUTH_REQUEST_NOTICE} from './slow-auth-request-notice.ts'

const resendIconVariants = cva('', {
	variants: {
		isPending: {
			true: 'animate-spin',
		},
	},
})

/**
 * Resend action with an always-mounted polite live region for its outcome.
 *
 * The success notice stays inline instead of using the standard mutation
 * toast: it explains the uniform conditional delivery and the wait before
 * another request while the user is still entering the new code, so it must
 * remain visible after a toast would expire. Keeping the region mounted empty
 * lets assistive tech observe it before the text is inserted. The caller
 * supplies `pending` from its resend mutation so the button and page share the
 * server-request state; the pending notice stays mounted while submission is
 * blocked.
 */
export function RecoveryCodeResendButton({
	onResend,
	notice,
	disabled = false,
	pending,
}: {
	/** Resolves true when the request was sent, false when client validation stopped it */
	onResend: () => Promise<boolean>
	notice: string
	disabled?: boolean
	/** The resend mutation's pending state */
	pending: boolean
}) {
	const [message, setMessage] = useState<string | null>(null)

	return (
		<>
			<PendingActionButton
				variant="outline"
				size="sm"
				className="w-fit! self-center text-muted-foreground"
				pending={pending}
				disabled={disabled}
				pendingNotice={SLOW_AUTH_REQUEST_NOTICE}
				noticeClassName="text-center"
				onClick={async () => {
					setMessage(null)

					try {
						const sent = await onResend()

						if (sent) setMessage(notice)
					} catch (error) {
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
				<RotateCw data-icon="inline-start" className={resendIconVariants({isPending: pending})} />
				Send a new code
			</PendingActionButton>
			<div aria-live="polite" className="block empty:sr-only">
				{message && <FieldDescription>{message}</FieldDescription>}
			</div>
		</>
	)
}
