/**
 * Copy emitted by the user restore and resend ops.
 *
 * The grant id is the only public handle, so an unknown id gets one neutral
 * answer. A known grant gets state-specific copy; the inbox owner already holds
 * the link and the email.
 */

/** Unknown grant id (or a ban refusal, which must not reveal the ban). */
export const RESTORE_LINK_INVALID_MESSAGE =
	'This reactivation link is invalid or has expired. Check the email we sent you.'

/** The stored restore window closed. */
export const RESTORE_LINK_EXPIRED_MESSAGE = 'The account can no longer be reactivated.'

/** Another restore already closed this grant group. */
export const RESTORE_ALREADY_RESTORED_MESSAGE = 'Sign in to continue.'

/** The submitted code does not match the current generation. */
export const RESTORE_CODE_INVALID_MESSAGE =
	'That reactivation code doesn’t match. Check it and try again, or request a new one.'

/** The code generation outlived its two-hour lifespan. */
export const RESTORE_CODE_EXPIRED_MESSAGE =
	'That reactivation code has expired. Request a new one and try again.'

/** The address was re-registered between removal and restore. */
export const RESTORE_ADDRESS_TAKEN_MESSAGE =
	'That email address is no longer available. The account could not be reactivated.'
