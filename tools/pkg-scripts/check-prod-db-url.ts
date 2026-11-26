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

const host = url.hostname
	.replace(/^\[|\]$/gu, '')
	.replace(/\.$/u, '')
	.toLowerCase()

if (host === '') {
	fail('DATABASE_URL has no host', 'export the direct production connection string, then retry')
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
