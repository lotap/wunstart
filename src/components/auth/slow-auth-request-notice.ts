/**
 * Auth hashing waits on the AuthHasher Durable Object queue; a refresh does not
 * skip that work and can add another request. Wait long enough that normal
 * hashing never shows the notice, short enough to explain a saturated queue.
 */
export const SLOW_AUTH_REQUEST_NOTICE = {
	text: 'This is taking longer than usual. Keep this page open — there’s no need to refresh.',
	delayMs: 10_000,
}
