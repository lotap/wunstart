/** Trusted-source policy constants. */

/**
 * How long a trusted source remains trusted after its last credential-backed
 * success. Each credential-backed success from the source slides the expiry;
 * sign-out, session expiry, and credential changes do not erase it. Bounded so
 * old or shared networks stop being trusted unless re-proven.
 */
export const TRUSTED_SOURCE_WINDOW = '30 days'

/**
 * Per-user active-row bound. Recording a source archives expired rows and the
 * oldest rows beyond this cap in the same transaction, so the active table
 * stays bounded by accounts × this cap without a global sweep.
 */
export const TRUSTED_SOURCE_MAX_PER_USER = 10
