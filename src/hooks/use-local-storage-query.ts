import {
	queryOptions,
	useMutation,
	useQuery,
	useQueryClient,
	type QueryClient,
} from '@tanstack/react-query'
import {DateTime, Result, Schema} from 'effect'
import type {ConstraintDecoder} from 'effect/Schema'
import {useEffect} from 'react'

type PersistingDataProps<T extends ConstraintDecoder<unknown>> = {
	key: string
	schema: T
}

const Expiry = Schema.Struct({
	expiresAt: Schema.DateTimeUtc,
})

const getLocalStorageItem = <T extends ConstraintDecoder<unknown>>({
	key,
	schema,
}: PersistingDataProps<T>) => {
	/** Get the locally stored data */
	const stateStr = localStorage.getItem(key)

	/** Return null if not found */
	if (!stateStr) return null

	/** Parse the stored JSON string; remove and return null if it's malformed */
	let rawState: unknown

	try {
		rawState = JSON.parse(stateStr)
	} catch {
		localStorage.removeItem(key)

		return null
	}

	/** Parse the stored JSON string with the given schema */
	const parsed = Schema.decodeUnknownResult(schema)(rawState)

	/** If parsing succeeds, check for an expiredAt field */
	if (Result.isSuccess(parsed)) {
		const parsedExpiry = Schema.decodeUnknownResult(Expiry)(parsed.success)

		/** If no expiredAt field or expiredAt is in the future, return the parsed data */
		if (Result.isFailure(parsedExpiry) || DateTime.isFutureUnsafe(parsedExpiry.success.expiresAt)) {
			return parsed.success
		}
	}

	/** Otherwise, delete the bad or expired data and return null */
	localStorage.removeItem(key)

	return null
}

/** Cache key for a localStorage-backed query; clears and the hook share it so they cannot drift. */
const localStorageQueryKey = (key: string) => ['localStorage', key] as const

/**
 * Removes a localStorage-backed query from storage and the query cache.
 *
 * Removing the key fires the `storage` event, so other tabs re-read it through
 * {@link useLocalStorageQuery}; this tab drops the cached entry because that
 * query never goes stale. Storage can be unavailable, so the cached entry still
 * clears when the remove throws.
 */
export function clearLocalStorageQuery(queryClient: QueryClient, key: string) {
	if (typeof window !== 'undefined') {
		try {
			window.localStorage.removeItem(key)
		} catch {
			/** Storage can be unavailable; the cached entry still clears. */
		}
	}

	queryClient.removeQueries({queryKey: localStorageQueryKey(key)})
}

export function useLocalStorageQuery<T extends ConstraintDecoder<unknown>>({
	key,
	schema,
}: PersistingDataProps<T>) {
	const queryClient = useQueryClient()

	const localStorageQueryOptions = queryOptions({
		queryKey: localStorageQueryKey(key),
		queryFn: () => getLocalStorageItem({key, schema}),
		staleTime: Infinity,
		gcTime: 24 * 60 * 60 * 1000, // 24 hrs in ms
	})

	const query = useQuery(localStorageQueryOptions)

	const mutation = useMutation({
		// Partial<> of the unresolved schema Type reads as {} to the rule;
		// every caller instantiates with an object schema, so the update
		// shape is exact where used.
		// oxlint-disable-next-line typescript/no-generated-empty-object-type
		mutationFn: async (data: Partial<T['Type']>) => {
			let newData

			if (Schema.is(Schema.String)(data)) {
				newData = data
			} else if (query.isSuccess && query.data) {
				newData = {...query.data, ...data}
			} else {
				const storedData = getLocalStorageItem({key, schema})
				newData = storedData === null ? data : {...storedData, ...data}
			}

			localStorage.setItem(key, JSON.stringify(newData))

			return newData
		},
		onSettled: () => queryClient.invalidateQueries({queryKey: localStorageQueryOptions.queryKey}),
	})

	const remove = () => clearLocalStorageQuery(queryClient, key)

	useEffect(() => {
		const handleStorage = (e: StorageEvent) => {
			if (e.key === key) {
				void queryClient.invalidateQueries({queryKey: localStorageQueryOptions.queryKey})
			}
		}

		window.addEventListener('storage', handleStorage)

		return () => window.removeEventListener('storage', handleStorage)
	}, [key, queryClient, localStorageQueryOptions.queryKey])

	return {query, mutation, remove}
}
