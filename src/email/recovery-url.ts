/** Public path of the signed-out email-change recovery page. */
const RECOVERY_PATH = '/recover-email'

/**
 * Typed recovery-page address for account mail. Built from `APP_URL` alone,
 * never from request headers; security mail carries the address as text, not a
 * link.
 */
export const recoveryUrl = (appUrl: string) => `${appUrl.replace(/\/$/, '')}${RECOVERY_PATH}`
