import type {QueryClient} from '@tanstack/react-query'

import {clearLocalStorageQuery} from '#/hooks/use-local-storage-query.ts'

/** Storage key for the sign-in form’s persisted step. */
export const SIGN_IN_FORM_STATE_KEY = 'sign-in-state'

/**
 * Drop the sign-in form’s persisted step and query entry on an explicit
 * sign-out or account removal, so the next visit starts at the email step
 * instead of a passcode screen left over from an earlier attempt.
 */
export function clearSignInFormState(queryClient: QueryClient) {
	clearLocalStorageQuery(queryClient, SIGN_IN_FORM_STATE_KEY)
}
