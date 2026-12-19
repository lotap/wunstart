import {DUMMY_ARGON2_HASH, verifyTarget} from '#/db/ops/auth/_hashing.ts'
import {withPreAuthHashing} from '#/db/ops/auth/_pre-auth-hasher.ts'

/**
 * Runs the same Argon2 work as a real recovery-code check when there is no
 * anchor or no code to check, so response timing does not reveal whether the
 * address is in a recovery window.
 */
export const verifyDummyRecoveryCode = (code: string, ipAddress: string) =>
	verifyTarget(DUMMY_ARGON2_HASH, code).pipe(withPreAuthHashing(ipAddress))
