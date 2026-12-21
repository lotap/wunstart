// `nodeBuiltinImport` suggests Effect's Crypto service, which needs a platform
// layer this app does not install. node:crypto is available in both the Workers
// and Node runtimes.
// @effect-diagnostics-next-line nodeBuiltinImport:off
import {createHmac} from 'node:crypto'

import {ipNetwork} from '#/db/helpers/ip-network.ts'
import {isClientIpAddress} from '#/db/helpers/ip-sentinels.ts'

/**
 * AuthHasher DO name for authenticated work.
 *
 * Every authenticated call site uses this prefix so the key space cannot
 * collide with the pre-auth network keys.
 */
export const userHasherKey = (userId: string) => `user:${userId}`

/**
 * AuthHasher DO name for unauthenticated pre-auth hashing.
 *
 * Keys by an HMAC-SHA-256 digest of the client network under the dedicated
 * `HASHER_SHARD_SECRET`, never the raw address or an identity: IPv4 networks
 * are /32, so the HMAC keeps the address out of the Durable Object name while
 * cookie clearing and known-email targeting still cannot fan out across
 * Durable Objects. Fails closed for malformed input, the system-ops sentinel,
 * and an empty secret.
 */
export const preAuthHasherKey = (ipAddress: string, secret: string) => {
	if (!isClientIpAddress(ipAddress))
		throw new Error('pre-auth hasher key requires a client IP address')

	if (secret.trim() === '') throw new Error('pre-auth hasher key requires a secret')

	return `net:${createHmac('sha256', secret)
		.update(`pre-auth-hasher:${ipNetwork(ipAddress)}`)
		.digest('hex')}`
}
