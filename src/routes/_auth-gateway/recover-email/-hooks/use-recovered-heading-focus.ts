import {useEffect, useRef} from 'react'

/**
 * Focuses the recovered-state heading once submission replaces the form, so
 * keyboard and screen-reader users land on the outcome instead of a removed
 * control.
 */
export function useRecoveredHeadingFocus(isRecovered: boolean) {
	const headingRef = useRef<HTMLHeadingElement>(null)

	useEffect(() => {
		if (isRecovered) headingRef.current?.focus()
	}, [isRecovered])

	return headingRef
}
