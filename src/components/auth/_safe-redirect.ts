const MAX_REDIRECT_LENGTH = 2048

/**
 * True for a same-origin absolute path that cannot become protocol-relative.
 *
 * Checks the raw path and its decoded form: a browser or an intermediate can
 * decode `%2f%2f` into a leading `//`, and a backslash is treated as a path
 * separator by special URL parsers. Malformed percent-encoding fails closed.
 */
const isSingleSlashPath = (pathname: string) => {
	if (!pathname.startsWith('/') || pathname.startsWith('//') || pathname.includes('\\'))
		return false

	try {
		const decoded = decodeURIComponent(pathname)

		return !decoded.startsWith('//') && !decoded.includes('\\')
	} catch {
		return false
	}
}

/**
 * Resolve a `redirect` search param to a same-origin path, or `/`.
 *
 * `origin` is a parameter so the rule is testable without a browser; the
 * call site passes `window.location.origin`. Only a single-slash path with its
 * query and hash survives — the origin comparison covers scheme, host, and
 * port, userinfo must be absent, and protocol-relative or backslash variants
 * never reach the router.
 */
export function safeRedirectTarget(raw: string | undefined, origin: string): string {
	if (!raw || raw.length > MAX_REDIRECT_LENGTH) return '/'

	try {
		const base = new URL(origin)

		/** An opaque origin makes every same-origin comparison meaningless */
		if (base.origin === 'null') return '/'

		const target = new URL(raw, base)

		if (target.origin !== base.origin) return '/'

		if (target.username || target.password) return '/'

		if (!isSingleSlashPath(target.pathname)) return '/'

		return `${target.pathname}${target.search}${target.hash}`
	} catch {
		/** Malformed params (e.g. `redirect=https://[`) must not fail the sign-in */
		return '/'
	}
}
