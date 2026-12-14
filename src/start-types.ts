import type {AnonContext} from './middleware/verify-anon.ts'
import type {AuthContext} from './middleware/verify-auth.ts'

/**
 * The context the global function middleware chain provides to every server
 * function. A verification outage throws 503 before a handler runs, so auth is
 * authenticated or null and anon is verified or null.
 */
export interface GlobalServerFnContext {
	ipAddress: string
	userAgent: string
	country: string
	city: string | null
	region: string | null
	timezone: string | null
	auth: AuthContext['auth']
	anon: AnonContext['anon']
}
