import {queryOptions, type QueryClient} from '@tanstack/react-query'
import type {useServerFn} from '@tanstack/react-start'

import type {handleGetUserProfile} from '#/server-fns/handle-get-user-profile.ts'
import type {handleSessionsAndClearDeadSession} from '#/server-fns/handle-sessions-and-clear-dead-session.ts'

/** Query key for the signed-in user’s session list. */
export const sessionsQueryKey = ['sessions'] as const

/** Query key for the signed-in user’s profile. */
export const userProfileQueryKey = ['userProfile'] as const

/**
 * Query key for the sudo-gated full email address. Never shares the profile
 * key; callers enable it only under sudo and drop it when sudo lapses so a
 * stale full address cannot defeat profile masking.
 */
export const userEmailQueryKey = ['userEmail'] as const

/** The signed-in user’s session list. */
export const sessionsQueryOptions = ({
	serverFn,
}: {
	serverFn: ReturnType<typeof useServerFn<typeof handleSessionsAndClearDeadSession>>
}) =>
	queryOptions({
		queryKey: sessionsQueryKey,
		queryFn: () => serverFn(),
	})

/** The signed-in user’s profile query. */
export const userProfileQueryOptions = ({
	serverFn,
}: {
	serverFn: ReturnType<typeof useServerFn<typeof handleGetUserProfile>>
}) =>
	queryOptions({
		queryKey: userProfileQueryKey,
		queryFn: () => serverFn(),
		staleTime: Infinity,
	})

/**
 * Storage key used to tell other tabs that the signed-in identity changed.
 * Auth cookies are shared across tabs; React Query is not.
 */
export const authTransitionStorageKey = 'auth-identity-transition'

/**
 * Storage key used to tell other tabs that the signed-in user’s profile,
 * sessions, or privileged caches changed without an identity swap.
 */
export const sameUserUpdateStorageKey = 'auth-same-user-update'

function writeStorageMarker(key: string) {
	if (typeof window === 'undefined') return

	try {
		/**
		 * Only needs to change. Avoid `crypto.randomUUID()`: it is unavailable
		 * in insecure contexts such as an HTTP LAN preview, where the swallowed
		 * error would silently disable cross-tab sync.
		 */
		window.localStorage.setItem(
			key,
			`${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`,
		)
	} catch {
		/** Storage can be unavailable; cross-tab sync is best-effort. */
	}
}

/**
 * Drop every cached query when the signed-in identity changes.
 *
 * React Query keeps data across route changes, so without this the next user
 * can see the previous identity’s session list, profile, or email, and an
 * in-flight fetch from the old identity can settle into the new mount.
 * `clear()` instead of a key list: profile already uses `staleTime: Infinity`,
 * and a future identity-scoped query must not be forgotten.
 *
 * Also leave a storage marker: cookies are shared across tabs, so other open
 * tabs clear their cache and refresh the router through `useAuthCacheSync`.
 */
export function clearIdentityCache(queryClient: QueryClient) {
	queryClient.clear()
	writeStorageMarker(authTransitionStorageKey)
}

/**
 * Tell other tabs that this user’s profile or sessions changed, or that a
 * privileged cache should be dropped.
 *
 * Only the marker is written; the acting tab updates its own cache. The
 * storage listener stays read-only so markers never ping-pong between tabs.
 * Full identity transitions use {@link clearIdentityCache} instead.
 */
export function notifyOtherTabsSameUserUpdate() {
	writeStorageMarker(sameUserUpdateStorageKey)
}
