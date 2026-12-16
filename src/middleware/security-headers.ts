import {randomBytes} from 'node:crypto'

import {createMiddleware} from '@tanstack/react-start'
import {getRequestProtocol, setResponseHeader} from '@tanstack/react-start/server'

/** A production bundle, including `build:preview`; it selects the nonce policy. */
const nonceCsp = import.meta.env.PROD

/** Only a deployed server enforces TLS; `build:preview` runs locally with `MODE=development`. */
const deployedServer = import.meta.env.MODE === 'production'

/**
 * A loopback host never owns TLS, so redirecting it dead-ends the browser. This
 * covers a production-mode build served locally (a bare `vite preview`, a
 * container) as well as the dev forwarder, including trailing-dot aliases,
 * `127.0.0.0/8`, and IPv4-mapped IPv6 loopback addresses.
 */
const isLoopbackIpv4 = (host: string) => {
	const octets = host.split('.')

	return (
		octets.length === 4 &&
		octets[0] === '127' &&
		octets.every((octet) => /^\d{1,3}$/.test(octet) && Number(octet) <= 255)
	)
}

const isLoopbackHost = (url: URL) => {
	const host = url.hostname.toLowerCase().replace(/\.+$/, '')

	if (host === 'localhost' || host.endsWith('.localhost') || host === '0.0.0.0') {
		return true
	}

	if (isLoopbackIpv4(host)) return true

	const ipv6 = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host

	if (ipv6 === '::1') return true

	/** WHATWG URL canonicalizes `::ffff:127.0.0.1` to `::ffff:7f00:1`. */
	const mapped = /^::ffff:([0-9a-f]{1,4}):[0-9a-f]{1,4}$/.exec(ipv6)

	return mapped !== null && Number.parseInt(mapped[1] ?? '', 16) >> 8 === 0x7f
}

/**
 * Development keeps an enforced policy, but Vite injects the React Refresh
 * preamble and HMR client without a nonce, so scripts need `'unsafe-inline'`,
 * and the HMR socket needs `ws:`.
 *
 * `style-src` allows inline styles in both modes because Base UI positions
 * floating elements through `style` attributes, which a nonce cannot cover.
 */
const developmentCsp = [
	"default-src 'self'",
	"script-src 'self' 'unsafe-inline' 'unsafe-eval'",
	"style-src 'self' 'unsafe-inline'",
	"img-src 'self' data:",
	"font-src 'self' data:",
	"connect-src 'self' ws: wss:",
	"base-uri 'self'",
	"object-src 'none'",
	"frame-ancestors 'none'",
	"form-action 'self'",
].join('; ')

/**
 * Every script element TanStack Start renders carries the request nonce
 * (`router.options.ssr.nonce`), including the inline hydration payload.
 * `'self'` stays as the fallback for browsers without nonce support.
 */
const productionCsp = (nonce: string, upgradeInsecureRequests: boolean) =>
	[
		"default-src 'self'",
		`script-src 'self' 'nonce-${nonce}'`,
		"style-src 'self' 'unsafe-inline'",
		"img-src 'self' data:",
		"font-src 'self'",
		"connect-src 'self'",
		"base-uri 'self'",
		"object-src 'none'",
		"frame-ancestors 'none'",
		"form-action 'self'",
		// A loopback request never receives the redirect above, so upgrading its
		// assets would point the browser at a TLS listener that does not exist.
		...(upgradeInsecureRequests ? ['upgrade-insecure-requests'] : []),
	].join('; ')

/**
 * Security headers for every response Start handles, including
 * `X-Content-Type-Options: nosniff`.
 *
 * Documents are no-store: the root loader resolves identity and the router
 * serializes loader data into the hydration payload, so a stored document
 * would replay one visitor’s data to another. A stored nonce would also
 * defeat the policy. Server functions carry their own no-store default, and
 * static assets are answered before Start runs.
 */
export const securityHeaders = createMiddleware().server(({next, request, handlerType}) => {
	/**
	 * Workers is the only supported runtime, so the request URL’s protocol is
	 * the actual scheme. Do not read `X-Forwarded-Proto`: a client can set it
	 * when the origin is reachable directly, and a trusted proxy would need
	 * explicit configuration.
	 */
	const https = getRequestProtocol({xForwardedProto: false}) === 'https'
	const target = new URL(request.url)
	const loopback = isLoopbackHost(target)

	/**
	 * HSTS only binds when delivered over TLS. The value is deliberately below
	 * the browser cap and omits `includeSubDomains`/`preload`: whether sibling
	 * subdomains are HTTPS-only is a zone decision, not the app’s.
	 *
	 * Only a deployed server sends it, and never for loopback: a local HTTPS
	 * preview must not pin `localhost` in the browser’s HSTS store.
	 */
	if (deployedServer && https && !loopback) {
		setResponseHeader('Strict-Transport-Security', 'max-age=15552000')
	}

	/**
	 * Cloudflare terminates TLS at the edge, so the Worker sees the client’s
	 * scheme. The zone’s “Always Use HTTPS” setting remains the primary control;
	 * this is the in-repo backstop for a zone where it is off. It runs before the
	 * handler-type check, so a server-function request over http is rejected and
	 * retried over https instead of being processed; a 308 preserves the method
	 * and body. It cannot protect the first transmission — only HSTS or the zone
	 * setting can.
	 */
	if (deployedServer && !https && !loopback) {
		return new Response(null, {
			status: 308,
			headers: {
				'location': `https://${target.host}${target.pathname}${target.search}`,
				'Cache-Control': 'no-store',
				'X-Content-Type-Options': 'nosniff',
			},
		})
	}

	/** Defense in depth for every response Start handles; CSP bounds documents. */
	setResponseHeader('X-Content-Type-Options', 'nosniff')

	if (handlerType !== 'router') return next()

	setResponseHeader('Cache-Control', 'no-store')
	setResponseHeader('Vary', 'Cookie')
	// Legacy fallback; `frame-ancestors` owns the policy in modern browsers.
	setResponseHeader('X-Frame-Options', 'DENY')

	if (nonceCsp) {
		const nonce = randomBytes(16).toString('base64')
		setResponseHeader('Content-Security-Policy', productionCsp(nonce, deployedServer && !loopback))

		return next({context: {nonce}})
	}

	setResponseHeader('Content-Security-Policy', developmentCsp)

	return next()
})
