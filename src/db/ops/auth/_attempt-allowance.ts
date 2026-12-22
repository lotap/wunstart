import {Effect} from 'effect'

import {claimAndCaptureEvaluatedAt} from '#/db/helpers/evaluated-at-fns.ts'
import {ipNetwork} from '#/db/helpers/ip-network.ts'
import {isClientIpAddress} from '#/db/helpers/ip-sentinels.ts'
import {lockScopeKey, lockScopes} from '#/db/helpers/lock-scopes-fns.ts'
import {DB} from '#/db/index.ts'
import {AUTH_ATTEMPT_ALLOWANCE, AUTH_ATTEMPT_WINDOW} from '#/db/models/auth-attempts/consts.ts'
import * as authAttemptsQueries from '#/db/models/auth-attempts/queries.ts'
import type {AttemptScope} from '#/db/models/auth-attempts/validations.ts'
import {retryRollbackSafeDb} from '#/db/ops/_retry.ts'

/**
 * Upserts the auth attempt row for one scope/target while under its allowance.
 *
 * The row is upserted before any hashing, so a crash after this call leaves the
 * count recorded (fail-closed): an interrupted request cannot be replayed for free.
 * Returns whether the upsert was allowed; the op owns the denial and the
 * audit row.
 */
const upsertAuthAttemptAndGetAllowed = Effect.fn('upsertAuthAttemptAndGetAllowed')(function* ({
	scope,
	target,
	allowance,
}: {
	scope: AttemptScope
	target: string
	allowance: number
}) {
	const db = yield* DB

	const [countRow] = yield* retryRollbackSafeDb(
		db.transaction((tx) =>
			Effect.gen(function* () {
				const claim = lockScopes([lockScopeKey('auth_attempt', scope, target)], tx).pipe(
					Effect.flatMap(() =>
						authAttemptsQueries.lockByScopeAndTargetForUpdate({scope, target}, tx),
					),
				)

				const {evaluatedAt} = yield* claimAndCaptureEvaluatedAt(tx, claim)

				return yield* authAttemptsQueries.upsert(
					{
						scope,
						target,
						window: AUTH_ATTEMPT_WINDOW,
						allowance,
						evaluatedAt,
					},
					tx,
				)
			}),
		),
	)

	return {allowed: countRow !== undefined}
})

/**
 * True when this presentation escapes the credential ban and allowance: the user
 * exists and the request comes from a live trusted source for that account.
 *
 * The ban pre-check and `enforceAuthAttemptAllowance` both use it, so they cannot
 * disagree about which presentations are exempt. It keeps a trusted network usable
 * while an attacker elsewhere fills the credential allowance; a presentation from
 * a new network still shares that allowance and can be denied until the window
 * rolls. The network allowance never takes this escape.
 *
 * Trusted sources are account-level and recorded only on credential-backed
 * success, so an IPv6 `/64` counts as one trusted source: every host in it shares
 * the exemption and the ban.
 */
export const skipsCredentialAttempt = ({
	user,
	ipAddress,
}: {
	user: {hasTrustedSource: boolean} | undefined
	ipAddress: string
}) => user !== undefined && isClientIpAddress(ipAddress) && user.hasTrustedSource

/**
 * Charges the client network's fixed-window allowance. Used on its own when a
 * request has no credential to key (an unknown restore grant), and composed
 * by {@link enforceAuthAttemptAllowance} as the durable backstop.
 */
export const enforceNetworkAuthAttemptAllowance = Effect.fn('enforceNetworkAuthAttemptAllowance')(
	function* ({ipAddress}: {ipAddress: string}) {
		return yield* upsertAuthAttemptAndGetAllowed({
			scope: 'NETWORK',
			target: ipNetwork(ipAddress),
			allowance: AUTH_ATTEMPT_ALLOWANCE.network,
		})
	},
)

/**
 * Charges the signed-in account's fixed-window allowance for an authenticated
 * credential operation (reverify, signed-in passcode send/verify, email-change
 * passcode verify). Runs before hashing/sending so account-level throttling is
 * independent of ban weight; USER scope is never charged by auth failures.
 */
export const enforceAccountAuthAttemptAllowance = Effect.fn('enforceAccountAuthAttemptAllowance')(
	function* ({userId}: {userId: string}) {
		return yield* upsertAuthAttemptAndGetAllowed({
			scope: 'ACCOUNT',
			target: userId,
			allowance: AUTH_ATTEMPT_ALLOWANCE.account,
		})
	},
)

/**
 * Enforces the auth attempt allowance for an unauthenticated credential
 * presentation, against the client network and, unless the trusted-source
 * escape applies, the claimed email.
 *
 * The network denial short-circuits: the request never hashes, so it must not
 * upsert the email's row. The network row is charged first, so a credential
 * denial has already spent a network slot; reversing the order would let a
 * blocked network drain a claimed email's allowance. Returns `allowed: false`
 * when either target is at its allowance; the calling op owns the denial and
 * the audit row.
 */
export const enforceAuthAttemptAllowance = Effect.fn('enforceAuthAttemptAllowance')(function* ({
	ipAddress,
	email,
	user,
}: {
	ipAddress: string
	email: string
	user: {hasTrustedSource: boolean} | undefined
}) {
	const networkAttempt = yield* enforceNetworkAuthAttemptAllowance({ipAddress})

	if (!networkAttempt.allowed) return {allowed: false}

	const credentialAttempt = skipsCredentialAttempt({user, ipAddress})
		? undefined
		: yield* upsertAuthAttemptAndGetAllowed({
				scope: 'CREDENTIAL',
				target: email,
				allowance: AUTH_ATTEMPT_ALLOWANCE.credential,
			})

	if (credentialAttempt?.allowed === false) return {allowed: false}

	return {allowed: true}
})
