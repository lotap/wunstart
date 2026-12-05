import type {QueryClient} from '@tanstack/react-query'

/** Storage key for the sign-in email prefill, shared with its query entry. */
export const LAST_USED_EMAIL_STORAGE_KEY = 'auth-email'

/**
 * Remove the last-used email from storage and the query cache.
 *
 * Explicit user actions only — sign-out, sign-out-all, account removal, and a
 * completed email change. Involuntary recovery keeps the prefill. Removing the
 * key fires the `storage` event, so other tabs re-read it through
 * {@link useLocalStorageQuery}; this tab drops the cached entry because that
 * query never goes stale.
 */
export function clearLastUsedEmail(queryClient: QueryClient) {
	if (typeof window !== 'undefined') {
		try {
			window.localStorage.removeItem(LAST_USED_EMAIL_STORAGE_KEY)
		} catch {
			/** Storage can be unavailable; the cached entry still clears. */
		}
	}

	queryClient.removeQueries({queryKey: ['localStorage', LAST_USED_EMAIL_STORAGE_KEY]})
}
