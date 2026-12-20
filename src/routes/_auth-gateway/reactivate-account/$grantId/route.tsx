import {createFileRoute} from '@tanstack/react-router'

import {pageMeta} from '#/lib/page-meta.ts'

import {RestoreUserPage} from './-components/restore-user-page.tsx'

export const Route = createFileRoute('/_auth-gateway/reactivate-account/$grantId')({
	// The grant UUID is a capability handle; keep the page out of indexing and canonical URLs.
	staticData: {noindex: true},
	component: App,
	head: () => ({
		meta: pageMeta(
			'Reactivate your account',
			'Use the code from the removal email to reactivate your account.',
		),
	}),
})

function App() {
	const {grantId} = Route.useParams()

	return (
		<section className="flex min-h-svh flex-col justify-center">
			<h1 className="sr-only">Reactivate your account</h1>
			{/**
			 * Key on the grant id so navigating between reactivation links remounts the
			 * page and discards stale outcome and resend state.
			 */}
			<RestoreUserPage key={grantId} grantId={grantId} />
		</section>
	)
}
