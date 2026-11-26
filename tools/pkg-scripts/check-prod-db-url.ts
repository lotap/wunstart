import {isIPv4, isIPv6} from 'node:net'
import process from 'node:process'

import {fail} from '../helpers/output.ts'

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
