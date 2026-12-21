import {isIPv4, isIPv6} from 'node:net'
import process from 'node:process'

import {fail} from '../helpers/output.ts'

// `db:migrate:prod` guard: reject loopback, shorthand, and malformed hosts
// before the break-glass migration can reach the branch database.
const raw = process.argv[2] ?? ''

let url: URL

try {
	url = new URL(raw)
} catch {
	fail(
		'DATABASE_URL is not a valid URL',
		'percent-encode special characters in the password, then retry',
	)
}

if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') {
	fail(
		`DATABASE_URL must be a postgres URL (got ${url.protocol})`,
		'export the direct production connection string, then retry',
	)
}

// `pg-connection-string` lets query parameters override the authority (`?host=`)
// and decodes a percent-encoded leading slash into a Unix socket host, so the
// guard resolves the same effective host instead of trusting `url.hostname`.
for (const parameter of ['host', 'hostaddr']) {
	if (url.searchParams.has(parameter)) {
		fail(
			`DATABASE_URL must not set ${parameter} as a query parameter`,
			'put the host in the URL authority (postgres://user:pass@host/db), then retry',
		)
	}
}

let decodedHostname: string

try {
	decodedHostname = decodeURIComponent(url.hostname)
} catch {
	fail(
		'DATABASE_URL host has invalid percent-encoding',
		'put a plain hostname or IP literal in the URL authority, then retry',
	)
}

const host = decodedHostname
	.replace(/^\[|\]$/gu, '')
	.replace(/\.$/u, '')
	.toLowerCase()

if (host === '') {
	fail('DATABASE_URL has no host', 'export the direct production connection string, then retry')
}

if (/[/\\\s]/u.test(host)) {
	fail(
		`DATABASE_URL host '${host}' is not a valid hostname`,
		'use a hostname or IP literal, not a socket path, then retry',
	)
}

// inet_aton accepts shorthand/octal/hex hosts, but URL keeps them opaque for a
// non-special scheme; reject numeric spellings that are not dotted-quad IPv4.
const numericShorthand =
	!isIPv4(host) && !isIPv6(host) && (/^[\d.]+$/u.test(host) || /^0x[0-9a-f.]+$/iu.test(host))

if (numericShorthand) {
	fail(
		`DATABASE_URL host '${host}' is not a valid IP literal`,
		'use a dotted-quad IPv4 address or a resolvable hostname, then retry',
	)
}

const loopback =
	host === 'localhost' ||
	host.endsWith('.localhost') ||
	(isIPv4(host) && (host.startsWith('127.') || host === '0.0.0.0')) ||
	(isIPv6(host) &&
		(host === '::1' ||
			host === '::' ||
			host === '0:0:0:0:0:0:0:1' ||
			host.startsWith('::ffff:7f') ||
			host.startsWith('::ffff:127.')))

if (loopback) {
	fail(
		`DATABASE_URL points at loopback host '${host}'`,
		'export the direct production connection string, then retry',
	)
}
