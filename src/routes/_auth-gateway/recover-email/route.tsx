import {createFileRoute} from '@tanstack/react-router'

import {pageMeta} from '#/lib/page-meta.ts'

import {RecoverEmailPage} from './-components/recover-email-page.tsx'

export const Route = createFileRoute('/_auth-gateway/recover-email')({
	component: App,
	head: () => ({
		meta: pageMeta('Recover your email', 'Restore your old email with the code we sent you.'),
	}),
})

function App() {
	return (
		<section className="flex min-h-svh flex-col justify-center">
			<h1 className="sr-only">Recover your email</h1>
			<RecoverEmailPage />
		</section>
	)
}
