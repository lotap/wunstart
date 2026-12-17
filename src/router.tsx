import {createRouter as createTanStackRouter} from '@tanstack/react-router'
import {setupRouterSsrQueryIntegration} from '@tanstack/react-router-ssr-query'
import {getGlobalStartContext} from '@tanstack/react-start'

import {RouteError} from './components/global/status-pages/route-error.tsx'
import {getContext} from './integrations/tanstack-query/root-provider.tsx'
import type {AudienceDeclaration} from './lib/resolve-audience.ts'
import {routeTree} from './routeTree.gen.ts'

export function getRouter() {
	const context = getContext()

	const router = createTanStackRouter({
		routeTree,
		context,
		/**
		 * Server-rendered scripts carry the request’s CSP nonce; the client reads
		 * it back from the `csp-nonce` meta tag the router emits.
		 */
		ssr: {nonce: getGlobalStartContext()?.nonce},
		// The docs page owns its scroll (top, hash, and panel selection); restoring
		// a cached position would override it.
		scrollRestoration: ({location}) => location.pathname !== '/docs',
		defaultPreload: 'intent',
		defaultPreloadStaleTime: 0,
		defaultViewTransition: true,
		defaultErrorComponent: RouteError,
	})

	setupRouterSsrQueryIntegration({router, queryClient: context.queryClient})

	return router
}

declare module '@tanstack/react-router' {
	interface Register {
		router: ReturnType<typeof getRouter>
	}

	interface HistoryState {
		welcome?: boolean
	}

	interface StaticDataRouteOption {
		/** Which header/footer pairing the route serves; `adaptive` resolves by auth in the root shell. */
		audience?: AudienceDeclaration
		/** Capability or unlisted routes: root head emits robots noindex and omits canonical/og:url. */
		noindex?: boolean
	}
}
