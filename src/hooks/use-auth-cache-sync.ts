import {useQueryClient} from '@tanstack/react-query'
import {useRouter} from '@tanstack/react-router'
import {useEffect} from 'react'

import {
	authTransitionStorageKey,
	sameUserUpdateStorageKey,
	sessionsQueryKey,
	userEmailQueryKey,
	userProfileQueryKey,
} from '#/components/auth/identity-cache.ts'

/**
 * Keep the query cache in sync with auth changes made by another tab.
 *
 * Cookies are shared across tabs but React Query is not: a sign-in, sign-out,
 * or account removal in one tab leaves the others holding the previous
 * identity’s profile, session list, and sudo-gated email. `clearIdentityCache`
 * writes a storage marker; this listener drops the cache and refreshes the
 * router here. A password or email change keeps the same user, so
 * `notifyOtherTabsSameUserUpdate` writes its own marker: other tabs refetch
 * profile and sessions and reset the privileged email query (notifying active
 * observers) without clearing their whole cache.
 */
export function useAuthCacheSync() {
	const queryClient = useQueryClient()
	const router = useRouter()

	useEffect(() => {
		const handleStorage = (event: StorageEvent) => {
			if (event.key === authTransitionStorageKey) {
				/**
				 * Clear directly instead of calling `clearIdentityCache`: that would
				 * write another marker and ping-pong between tabs. The key alone
				 * signals a full identity transition, including legacy markers with
				 * any payload.
				 */
				queryClient.clear()
				void router.invalidate().catch(() => undefined)

				return
			}

			if (event.key === sameUserUpdateStorageKey) {
				void queryClient.resetQueries({queryKey: userEmailQueryKey})
				void Promise.all([
					queryClient.invalidateQueries({queryKey: userProfileQueryKey}),
					queryClient.invalidateQueries({queryKey: sessionsQueryKey}),
				]).catch(() => undefined)
			}
		}

		window.addEventListener('storage', handleStorage)

		return () => window.removeEventListener('storage', handleStorage)
	}, [queryClient, router])
}
