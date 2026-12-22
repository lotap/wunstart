/**
 * Neutral 503 copy shared by ops failures and middleware when a request cannot
 * be served temporarily. Middleware-owned copy stays in `middleware/_messages.ts`.
 */
export const SERVICE_UNAVAILABLE_MESSAGE =
	'We hit a temporary snag on our end. Please try again in a moment.'
