import type {QueryClient} from '@tanstack/react-query'

import {clearLocalStorageQuery} from '#/hooks/use-local-storage-query.ts'

/** Storage key for the sign-in form’s persisted step. */
export const SIGN_IN_FORM_STATE_KEY = 'sign-in-state'

/** Storage key for the sign-up form’s persisted step. */
export const SIGN_UP_FORM_STATE_KEY = 'sign-up-state'

/**
 * Drop the persisted sign-in and sign-up form steps and their query entries on
 * an explicit sign-out, sign-out-all, or account removal, so the next visit
 * starts at the email step instead of a passcode screen left over from an
 * earlier attempt.
 */
export function clearAuthFormState(queryClient: QueryClient) {
	clearLocalStorageQuery(queryClient, SIGN_IN_FORM_STATE_KEY)
	clearLocalStorageQuery(queryClient, SIGN_UP_FORM_STATE_KEY)
}
