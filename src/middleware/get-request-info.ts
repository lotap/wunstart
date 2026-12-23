import {createMiddleware} from '@tanstack/react-start'
import {getRequestHeader, getRequestIP} from '@tanstack/react-start/server'
import {Result, Schema} from 'effect'

import {canonicalIp} from '#/db/helpers/ip-network.ts'
import {isClientIpAddress} from '#/db/helpers/ip-sentinels.ts'
import {
	CITY_MAX_LENGTH,
	COUNTRY_MAX_LENGTH,
	IpAddress,
	REGION_MAX_LENGTH,
	USER_AGENT_MAX_LENGTH,
} from '#/db/helpers/validators.ts'
import {SERVICE_UNAVAILABLE_MESSAGE} from '#/db/ops/messages.ts'
import {canonicalTimeZone} from '#/lib/timezone.ts'

import {throwKnownServerError} from './known-server-error.ts'

const PERCENT_ENCODED_PATTERN = /%[0-9A-Fa-f]{2}/

/** Percent-encoded UTF-8 can expand a character ninefold; keep slack before the cap. */
const MAX_HEADER_RAW_MULTIPLE = 12

/** Longest textual inet address (45 chars) with slack for surrounding whitespace. */
const IP_HEADER_MAX_LENGTH = 64

/** Read a header only when its raw size is bounded; oversized values are treated as absent. */
const readBoundedHeader = (header: string, maxLength: number) => {
	const raw = getRequestHeader(header)

	return raw && raw.length <= maxLength * MAX_HEADER_RAW_MULTIPLE ? raw : undefined
}

/** Decode a percent-encoded header value (e.g. CF's `cf-ipcity`), falling back to the raw value */
const decodeHeaderValue = (value: string) => {
	if (!PERCENT_ENCODED_PATTERN.test(value)) return value

	try {
		return decodeURIComponent(value)
	} catch {
		return value
	}
}

/** Cut to `maxLength` UTF-16 code units without leaving a split surrogate pair. */
const truncateHeader = (value: string, maxLength: number) => {
	const sliced = value.slice(0, maxLength)
	const last = sliced.charCodeAt(sliced.length - 1)

	return last >= 0xd800 && last <= 0xdbff ? sliced.slice(0, -1) : sliced
}

/** Normalize an optional geolocation header to a bounded value, or null when absent/empty */
const geoHeaderValue = (header: string, maxLength: number) => {
	const raw = readBoundedHeader(header, maxLength)

	return raw ? truncateHeader(decodeHeaderValue(raw.trim()), maxLength) || null : null
}

/** Read the `cf-timezone` visitor-location header as its canonical IANA zone, or null */
const timezoneHeaderValue = () => {
	const raw = geoHeaderValue('cf-timezone', 64)

	return raw ? canonicalTimeZone(raw) : null
}

/**
 * The current deployment target is Cloudflare Workers, where the edge
 * overwrites `cf-connecting-ip`. Do not trust `X-Forwarded-For`/`Forwarded`
 * here; a client can forge them when the origin is reachable directly. The
 * socket fallback assumes a directly exposed Node process; behind a local
 * proxy it is the proxy's address, so a proxied deployment must supply this
 * header. A per-deployment source setting is the portability follow-up.
 */
const TRUSTED_IP_HEADER = 'cf-connecting-ip' as const

/**
 * Development-only address when the local runtime exposes no socket address.
 *
 * Gate on DEV: only the development server may substitute loopback; a build
 * still fails closed.
 */
const DEV_CLIENT_IP = '127.0.0.1'

const decodeIp = Schema.decodeUnknownResult(IpAddress)

/** Resolve a raw header or socket value to a valid `inet` string, or null */
const resolveValidIp = (raw: string | undefined) => {
	if (!raw) return null

	const parsed = decodeIp(raw.trim())

	return Result.isSuccess(parsed) ? parsed.success : null
}

export const getRequestInfo = createMiddleware().server(({next}) => {
	/**
	 * Canonicalised first: an IPv4 client on a dual-stack listener or a proxy
	 * passthrough arrives as `::ffff:a.b.c.d`, and storing that spelling would
	 * display a mapped IPv6 address instead of the client’s IPv4 address. The
	 * result is still the full address for user-facing displays; the limiter,
	 * activities, bans, and trusted sources derive their network through
	 * `ipNetwork`, including the trusted-source lookup key. Never invent an
	 * address: a production request that cannot resolve a client IP fails
	 * closed, while development falls back to loopback so the app stays usable.
	 */
	const resolvedIp =
		resolveValidIp(readBoundedHeader(TRUSTED_IP_HEADER, IP_HEADER_MAX_LENGTH)) ??
		resolveValidIp(getRequestIP({xForwardedFor: false})) ??
		(import.meta.env.DEV ? DEV_CLIENT_IP : null)

	if (!resolvedIp || !isClientIpAddress(resolvedIp)) {
		throwKnownServerError(503, SERVICE_UNAVAILABLE_MESSAGE)
	}

	const ipAddress = canonicalIp(resolvedIp)

	const userAgent =
		truncateHeader(
			(readBoundedHeader('user-agent', USER_AGENT_MAX_LENGTH) ?? 'unknown').trim(),
			USER_AGENT_MAX_LENGTH,
		) || 'unknown'

	/**
	 * Geolocation varies by provider; defaults to Cloudflare's visitor-location headers.
	 * Country falls back to `XX` (CF's own "unknown client country" sentinel), while
	 * city/region/timezone stay null when absent — absence is not a place
	 */
	const country =
		truncateHeader(
			(readBoundedHeader('cf-ipcountry', COUNTRY_MAX_LENGTH) || 'XX').trim(),
			COUNTRY_MAX_LENGTH,
		) || 'XX'

	const city = geoHeaderValue('cf-ipcity', CITY_MAX_LENGTH)
	const region = geoHeaderValue('cf-region-code', REGION_MAX_LENGTH)
	const timezone = timezoneHeaderValue()

	return next({context: {ipAddress, userAgent, country, city, region, timezone}})
})
