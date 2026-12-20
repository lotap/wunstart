/** Public path of the signed-out email-change recovery page. */
const EMAIL_CHANGE_RECOVERY_PATH = '/recover-email'

/** Public path of the signed-out reactivation page; code names say restore. */
const RESTORE_PAGE_PATH = '/reactivate-account'

const baseUrl = (appUrl: string) => appUrl.replace(/\/+$/, '')

/**
 * Typed addresses for account mail. Built from `APP_URL` alone, never request
 * headers; security mail carries the address as text, not a link.
 */
export const emailChangeRecoveryUrl = (appUrl: string) =>
	`${baseUrl(appUrl)}${EMAIL_CHANGE_RECOVERY_PATH}`

export const restoreUserUrl = (appUrl: string, grantId: string) =>
	`${baseUrl(appUrl)}${RESTORE_PAGE_PATH}/${encodeURIComponent(grantId)}`
