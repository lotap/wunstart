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
import {isValidTimeZone} from '#/lib/timezone.ts'

import {SERVICE_UNAVAILABLE_MESSAGE} from './_messages.ts'
import {throwKnownServerError} from './known-server-error.ts'

const PERCENT_ENCODED_PATTERN = /%[0-9A-Fa-f]{2}/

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
	const raw = getRequestHeader(header)

	return raw ? truncateHeader(decodeHeaderValue(raw.trim()), maxLength) || null : null
}

/** Read the `cf-timezone` visitor-location header, returning null when absent or not a valid IANA zone */
const timezoneHeaderValue = () => {
	const raw = geoHeaderValue('cf-timezone', 64)

	return raw && isValidTimeZone(raw) ? raw : null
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
 * Gate on MODE: only a development-mode server may substitute loopback; a
 * production build uses mode production and still fails closed.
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
	 * passthrough arrives as `::ffff:a.b.c.d`, and Postgres reads that spelling
	 * as IPv6, so the SQL known-IP mask would take its `/64` branch and collapse
	 * every IPv4 client into one network. The result is still the full address
	 * for user-facing displays; the limiter, activities, and bans derive their
	 * network through `ipNetwork`, and the known-IP check masks in SQL from the
	 * same `IP_NETWORK_PREFIX`. Never invent an address: a production request
	 * that cannot resolve a client IP fails closed, while development falls back
	 * to loopback so the app stays usable.
	 */
	const resolvedIp =
		resolveValidIp(getRequestHeader(TRUSTED_IP_HEADER)) ??
		resolveValidIp(getRequestIP({xForwardedFor: false})) ??
		(import.meta.env.MODE === 'development' ? DEV_CLIENT_IP : null)

	if (!resolvedIp || !isClientIpAddress(resolvedIp)) {
		throwKnownServerError(503, SERVICE_UNAVAILABLE_MESSAGE)
	}

	const ipAddress = canonicalIp(resolvedIp)

	const userAgent =
		truncateHeader((getRequestHeader('user-agent') ?? 'unknown').trim(), USER_AGENT_MAX_LENGTH) ||
		'unknown'

	/**
	 * Geolocation varies by provider; defaults to Cloudflare's visitor-location headers.
	 * Country falls back to `XX` (CF's own "unknown client country" sentinel), while
	 * city/region/timezone stay null when absent — absence is not a place
	 */
	const country =
		truncateHeader((getRequestHeader('cf-ipcountry') || 'XX').trim(), COUNTRY_MAX_LENGTH) || 'XX'

	const city = geoHeaderValue('cf-ipcity', CITY_MAX_LENGTH)
	const region = geoHeaderValue('cf-region-code', REGION_MAX_LENGTH)
	const timezone = timezoneHeaderValue()

	return next({context: {ipAddress, userAgent, country, city, region, timezone}})
})
