import type {ComponentProps} from 'react'
import {useEffect, useState} from 'react'

import {Button} from '#/components/ui/button.tsx'
import {cn} from '#/lib/utils.ts'

function NoticeOutput({text, className}: {text: string; className?: string}) {
	return (
		<output
			aria-live="polite"
			className={cn(
				'block text-left text-sm leading-normal font-normal text-muted-foreground',
				className,
			)}
		>
			{text}
		</output>
	)
}

function DelayedPendingNotice({
	text,
	delayMs,
	className,
}: {
	text: string
	delayMs: number
	className?: string
}) {
	const [isVisible, setIsVisible] = useState(false)

	useEffect(() => {
		const timeout = setTimeout(() => setIsVisible(true), delayMs)

		return () => clearTimeout(timeout)
	}, [delayMs])

	if (!isVisible) return null

	return <NoticeOutput text={text} className={className} />
}

/**
 * Status line for a pending action. Without `delayMs` it renders immediately;
 * with `delayMs` it appears only after the delay while mounted. Mount
 * conditionally on the pending state so each attempt starts with a fresh timer
 * and unmounting clears it.
 */
function PendingNotice({
	text,
	delayMs,
	className,
}: {
	text: string
	delayMs?: number
	className?: string
}) {
	if (!delayMs) return <NoticeOutput text={text} className={className} />

	return <DelayedPendingNotice text={text} delayMs={delayMs} className={className} />
}

/**
 * Button for a standalone async action: disables while pending and mounts the
 * optional delayed notice beside it. The caller owns pending state, errors,
 * labels, and pending visuals (spinner/icon).
 */
export function PendingActionButton({
	pending,
	pendingNotice,
	noticeClassName,
	disabled,
	type = 'button',
	children,
	...buttonProps
}: ComponentProps<typeof Button> & {
	pending: boolean
	pendingNotice?: {text: string; delayMs?: number}
	noticeClassName?: string
}) {
	return (
		<>
			<Button {...buttonProps} type={type} disabled={disabled || pending}>
				{children}
			</Button>
			{pending && pendingNotice && <PendingNotice {...pendingNotice} className={noticeClassName} />}
		</>
	)
}
