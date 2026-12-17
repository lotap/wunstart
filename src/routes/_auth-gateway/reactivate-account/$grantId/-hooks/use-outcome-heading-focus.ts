import {useEffect, useRef} from 'react'

/**
 * Focuses a mount-time outcome heading so keyboard and screen-reader users
 * land on the outcome rather than a dropped form control.
 */
export function useOutcomeHeadingFocus() {
	const headingRef = useRef<HTMLHeadingElement>(null)

	useEffect(() => {
		headingRef.current?.focus()
	}, [])

	return headingRef
}
