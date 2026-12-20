/** Email passcode policy. */

/**
 * Wrong-code attempts before the verification row retires. Scoped to one code
 * generation: a resend rotates the passcode and starts a new budget. The
 * cross-code bounds are the failure weight this failure charges into the ban
 * scopes and, for unauthenticated presentations, the credential and network
 * auth attempt allowance (`_attempt-allowance.ts`).
 */
export const PASSCODE_MAX_ATTEMPTS_PER_CODE = 4

/** Passcode sends per activity window before the send weight reaches the threshold. */
export const PASSCODE_SENDS_PER_WINDOW = 10
