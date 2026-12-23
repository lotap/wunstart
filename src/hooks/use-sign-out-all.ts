import {useQueryClient} from '@tanstack/react-query'
import {useRouter} from '@tanstack/react-router'
import {useServerFn} from '@tanstack/react-start'

import {clearAuthFormState} from '#/components/auth/auth-form-storage.ts'
import {clearIdentityCache} from '#/components/auth/identity-cache.ts'
import {clearLastUsedEmail} from '#/components/auth/last-used-email.ts'
import {toast} from '#/components/ui/toast.tsx'
import {getUserFacingMessage} from '#/lib/user-facing-error.ts'
import {handleSignOutAll} from '#/server-fns/handle-sign-out-all.ts'

export function useSignOutAll() {
	const router = useRouter()
	const queryClient = useQueryClient()
	const signOutAllFn = useServerFn(handleSignOutAll)

	return async () => {
		try {
			await signOutAllFn()
			clearLastUsedEmail(queryClient)
			clearAuthFormState(queryClient)
			clearIdentityCache(queryClient)
			await router.invalidate()
		} catch (error) {
			toast.add({
				type: 'error',
				title: 'Sign out all failed',
				description: getUserFacingMessage(error),
			})
		}
	}
}
