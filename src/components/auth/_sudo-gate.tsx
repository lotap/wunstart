import {lazy, type ReactNode, useEffect, useState} from 'react'

import {AsyncBoundary} from '#/components/global/async-boundary.tsx'
import {Button} from '#/components/ui/button.tsx'
import {useHasSudo} from '#/contexts/has-sudo.tsx'

const ReverifyDrawer = lazy(() =>
	import('./_reverify-drawer.tsx').then((m) => ({default: m.ReverifyDrawer})),
)

/**
 * Chunk-load failure fallback: the lazy import caches its rejection, so only a
 * page reload can retry. Keep the action’s reverify prompt visible with the
 * reload affordance so the gate never renders blank.
 */
function ReverifyLoadError({text}: {text: string}) {
	return (
		<div role="alert" className="flex flex-col gap-3 text-center">
			<p>{text}</p>
			<p className="text-sm text-muted-foreground">
				Couldn’t load the verification form. Check your connection and reload the page.
			</p>
			<Button variant="outline" type="button" onClick={() => window.location.reload()}>
				Reload page
			</Button>
		</div>
	)
}

/**
 * Renders the children only while the sudo lease is live. Otherwise it opens
 * the reverify drawer and keeps a prompt with a manual trigger behind it.
 */
export function SudoGate({
	text,
	closeCallerDrawer,
	children,
}: {
	text: string
	closeCallerDrawer?: () => void
	children: ReactNode
}) {
	const {hasSudo} = useHasSudo()

	const [reverifyOpen, setReverifyOpen] = useState(false)

	useEffect(() => {
		/** setState in effect is necessary to allow first render to have the drawer closed */
		// oxlint-disable-next-line react/set-state-in-effect react-hooks-js/set-state-in-effect
		if (!hasSudo) setReverifyOpen(true)
	}, [hasSudo])

	if (hasSudo) return children

	return (
		<AsyncBoundary errorFallback={<ReverifyLoadError text={text} />}>
			<ReverifyDrawer
				open={reverifyOpen}
				setOpen={setReverifyOpen}
				closeCallerDrawer={closeCallerDrawer}
			/>
			{!reverifyOpen && (
				<div className="flex flex-col gap-3 text-center">
					<p>{text}</p>
					<Button variant="outline" type="button" onClick={() => setReverifyOpen(true)}>
						Reverify
					</Button>
				</div>
			)}
		</AsyncBoundary>
	)
}
