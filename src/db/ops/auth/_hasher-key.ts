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
 * Keys by the client network, never the raw address or an identity: cookie
 * clearing and known-email targeting cannot fan out across Durable Objects.
 * Fails closed for malformed input and the system-ops sentinel.
 */
export const preAuthHasherKey = (ipAddress: string) => {
	if (!isClientIpAddress(ipAddress))
		throw new Error('pre-auth hasher key requires a client IP address')

	return `net:${ipNetwork(ipAddress)}`
}
