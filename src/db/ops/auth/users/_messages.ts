/**
 * Copy emitted only by the email-change recovery ops.
 *
 * Every recovery failure branch returns this one message so the public page
 * cannot reveal whether an anchor exists, expired, or matched a wrong code.
 */
export const RECOVERY_GENERIC_FAILURE_MESSAGE =
	'That email and code don’t match. Check them and try again, or request a new code.'
