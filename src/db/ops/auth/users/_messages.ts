/**
 * Copy for email-change recovery and restore/resend. Recovery failures share one
 * message so the page cannot reveal whether an anchor exists.
 */

/** Every email-change recovery failure branch returns this one message. */
export const RECOVERY_GENERIC_FAILURE_MESSAGE =
	'That email and code don’t match. Check them and try again, or request a new code.'

/** Unknown grant id. */
export const RESTORE_GRANT_INVALID_MESSAGE =
	'This reactivation link is invalid or has expired. Check the email we sent you.'

/** The grant’s stored restore window (`windowExpiresAt`) closed. */
export const RESTORE_GRANT_EXPIRED_MESSAGE = 'The account can no longer be reactivated.'

/** Another restore already closed this grant group. */
export const RESTORE_ALREADY_RESTORED_MESSAGE = 'Sign in to continue.'

/** The submitted code does not match the current generation. */
export const RESTORE_CODE_INVALID_MESSAGE =
	'That reactivation code doesn’t match. Check it and try again, or request a new one.'

/** The submitted code generation outlived its lifespan (`RESTORE_CODE_EXPIRATION`). */
export const RESTORE_CODE_EXPIRED_MESSAGE =
	'That reactivation code has expired. Request a new one and try again.'

/** The address was re-registered between removal and restore. */
export const RESTORE_ADDRESS_TAKEN_MESSAGE =
	'That email address is no longer available. The account could not be reactivated.'
