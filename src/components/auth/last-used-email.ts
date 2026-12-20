import type {QueryClient} from '@tanstack/react-query'

import {clearLocalStorageQuery} from '#/hooks/use-local-storage-query.ts'

/** Storage key for the sign-in email prefill, shared with its query entry. */
export const LAST_USED_EMAIL_STORAGE_KEY = 'auth-email'

/**
 * Remove the last-used email from storage and the query cache.
 *
 * Explicit user actions only — sign-out, sign-out-all, account removal, and a
 * completed email change. Involuntary recovery keeps the prefill.
 */
export function clearLastUsedEmail(queryClient: QueryClient) {
	clearLocalStorageQuery(queryClient, LAST_USED_EMAIL_STORAGE_KEY)
}
