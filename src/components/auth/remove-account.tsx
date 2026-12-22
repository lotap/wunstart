import {useQueryClient} from '@tanstack/react-query'
import {useRouter} from '@tanstack/react-router'
import {useServerFn} from '@tanstack/react-start'
import {useState} from 'react'

import {PendingActionButton} from '#/components/global/pending-action-button.tsx'
import {Button} from '#/components/ui/button.tsx'
import {
	Drawer,
	DrawerClose,
	DrawerContent,
	DrawerHeader,
	DrawerTitle,
	DrawerTrigger,
} from '#/components/ui/drawer.tsx'
import {Spinner} from '#/components/ui/spinner.tsx'
import {toast} from '#/components/ui/toast.tsx'
import {RESTORE_WINDOW} from '#/db/models/user-restore-grants/consts.ts'
import {handleRemoveUser} from '#/server-fns/handle-remove-user.ts'

import {useDeadSessionRecovery} from './_hooks.ts'
import {SudoGate} from './_sudo-gate.tsx'
import {clearAuthFormState} from './auth-form-storage.ts'
import {clearIdentityCache} from './identity-cache.ts'
import {clearLastUsedEmail} from './last-used-email.ts'
import {SLOW_AUTH_REQUEST_NOTICE} from './slow-auth-request-notice.ts'

function ConfirmRemoval({closeRemoveAccountDrawer}: {closeRemoveAccountDrawer?: () => void}) {
	const handleRemoveUserFn = useServerFn(handleRemoveUser)
	const router = useRouter()
	const queryClient = useQueryClient()
	const recoverDeadSession = useDeadSessionRecovery()

	const [isRemoving, setIsRemoving] = useState(false)

	return (
		<SudoGate
			text="You must reverify your account before you can remove it"
			closeCallerDrawer={closeRemoveAccountDrawer}
		>
			<div className="flex grow flex-col items-center justify-center p-4">
				<div className="flex w-full max-w-md flex-col items-center gap-4 text-center">
					<p className="font-semibold text-destructive">
						This will remove your account and sign you out on&nbsp;all&nbsp;devices.
					</p>
					<p className="text-muted-foreground">
						We’ll send a reactivation code to your current email address. There is a grace period of{' '}
						{RESTORE_WINDOW} in which you can use it to reactivate your account.
					</p>

					<div className="mt-4 flex w-full grid-cols-2 flex-col gap-4 sm:grid">
						<div className="flex w-full flex-col gap-4 sm:order-2">
							<PendingActionButton
								variant="destructive"
								size="lg"
								className="w-full"
								pending={isRemoving}
								pendingNotice={SLOW_AUTH_REQUEST_NOTICE}
								noticeClassName="text-center"
								onClick={async () => {
									setIsRemoving(true)

									try {
										await handleRemoveUserFn()
										clearLastUsedEmail(queryClient)
										clearAuthFormState(queryClient)
										clearIdentityCache(queryClient)
										/** The account is gone, so leave the protected area before refreshing auth state */
										await router.navigate({to: '/', replace: true})
										await router.invalidate()
										toast.add({
											title: 'Your account has been removed',
											description: `We sent a reactivation code to your current email address. There is a grace period of ${RESTORE_WINDOW} in which you can use it to reactivate your account.`,
											type: 'success',
											timeout: 0,
										})
									} catch (error) {
										setIsRemoving(false)
										recoverDeadSession(error)
										toast.add({
											type: 'error',
											title:
												error instanceof Error
													? error.message
													: 'Something went wrong on our end. Please try again later.',
										})
									}
								}}
							>
								{isRemoving ? 'Removing…' : 'Remove My Account'}
								{isRemoving && <Spinner data-icon="inline-end" />}
							</PendingActionButton>
						</div>

						<DrawerClose
							render={
								<Button
									variant="outline"
									size="lg"
									className="w-full text-muted-foreground sm:order-1"
								/>
							}
							disabled={isRemoving}
						>
							Cancel
						</DrawerClose>
					</div>
				</div>
			</div>
		</SudoGate>
	)
}

export function RemoveAccountDrawer({triggerClassName}: {triggerClassName?: string}) {
	const [open, setOpen] = useState(false)

	return (
		<Drawer showSwipeHandle open={open} onOpenChange={setOpen}>
			<DrawerTrigger render={<Button variant="destructive" className={triggerClassName} />}>
				Remove account
			</DrawerTrigger>
			<DrawerContent className="min-h-2/3">
				<DrawerHeader>
					<DrawerTitle className="text-4xl font-bold">Remove your account</DrawerTitle>
				</DrawerHeader>
				<ConfirmRemoval
					closeRemoveAccountDrawer={() => {
						setOpen(false)
					}}
				/>
			</DrawerContent>
		</Drawer>
	)
}
