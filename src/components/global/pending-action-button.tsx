import {DateTime} from 'effect'
import type {ComponentProps} from 'react'
import {useEffect, useReducer, useState} from 'react'

import {Button} from '#/components/ui/button.tsx'
import {cn} from '#/lib/utils.ts'

export type PendingNoticeConfig = {text: string; delayMs?: number}

/**
 * Delayed notice text for one pending activation. Mounting stamps the
 * deadline; deactivation unmounts it so the next activation starts fresh.
 * Visibility is derived from the clock, and the timer only wakes the
 * component when the deadline passes. The wakeup rechecks the remaining time
 * and reschedules itself if the timer fires early. Renders bare text — the
 * container owns the styling.
 */
function DelayedNoticeText({text, delayMs}: {text: string; delayMs: number}) {
	const [visibleAt] = useState(() => DateTime.add(DateTime.nowUnsafe(), {milliseconds: delayMs}))
	const [, incTick] = useReducer((count: number) => count + 1, 0)

	useEffect(() => {
		let timeout: ReturnType<typeof setTimeout> | undefined

		const check = () => {
			const remaining = visibleAt.epochMilliseconds - DateTime.nowUnsafe().epochMilliseconds

			if (remaining <= 0) {
				incTick()

				return
			}

			timeout = setTimeout(check, remaining)
		}

		timeout = setTimeout(
			check,
			Math.max(visibleAt.epochMilliseconds - DateTime.nowUnsafe().epochMilliseconds, 0),
		)

		return () => clearTimeout(timeout)
	}, [visibleAt])

	const isVisible = visibleAt.epochMilliseconds <= DateTime.nowUnsafe().epochMilliseconds

	if (!isVisible) return null

	return text
}

/** Changing the delay starts a fresh deadline instead of reusing the old mount timestamp. */
function NoticeText({text, delayMs}: {text: string; delayMs?: number}) {
	if (!delayMs) return text

	return <DelayedNoticeText key={delayMs} text={text} delayMs={delayMs} />
}

/**
 * Status line for a pending action. The container mounts with the button —
 * empty and `sr-only` while no notice shows — so assistive tech observes it
 * before text is inserted; a region born with its text is commonly not
 * announced.
 */
function PendingNotice({
	pending,
	pendingNotice,
	className,
}: {
	pending: boolean
	pendingNotice: PendingNoticeConfig
	className?: string
}) {
	return (
		<div
			aria-live="polite"
			className={cn(
				'block text-left text-sm leading-normal font-normal text-muted-foreground empty:sr-only',
				className,
			)}
		>
			{pending && <NoticeText text={pendingNotice.text} delayMs={pendingNotice.delayMs} />}
		</div>
	)
}

/**
 * Button for a standalone async action: disables while pending and shows the
 * optional notice beside it. The caller owns pending state, errors, labels,
 * and pending visuals (spinner/icon).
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
	pendingNotice?: PendingNoticeConfig
	noticeClassName?: string
}) {
	return (
		<>
			<Button {...buttonProps} type={type} disabled={disabled || pending}>
				{children}
			</Button>
			{pendingNotice && (
				<PendingNotice
					pending={pending}
					pendingNotice={pendingNotice}
					className={noticeClassName}
				/>
			)}
		</>
	)
}
