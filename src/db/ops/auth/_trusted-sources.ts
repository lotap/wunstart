import {Effect} from 'effect'

import {captureEvaluatedAt} from '#/db/helpers/evaluated-at-fns.ts'
import {ipNetwork} from '#/db/helpers/ip-network.ts'
import {isClientIpAddress} from '#/db/helpers/ip-sentinels.ts'
import type {Tx} from '#/db/helpers/types.ts'
import * as trustedSourcesCascades from '#/db/models/trusted-sources/cascades.ts'
import * as trustedSourcesQueries from '#/db/models/trusted-sources/queries.ts'

/**
 * Records a credential-backed success's network as a trusted source for the
 * account, inside the auth transaction that proved the credential. Password
 * sign-in, passcode sign-in/sign-up, restore, and password/passcode reverify
 * call this; automatic refresh, failed attempts, and sign-out never do.
 *
 * Callers must run `recordTrustedSource` inside the auth transaction that
 * already holds the User-row lock (all current credential-success callers and
 * removal do); the lock serializes per-User cap pruning across concurrent
 * networks. One captured evaluation time drives the upsert and the prune, and
 * `recordedSourceId` protects same-row monotonicity and just-recorded survival.
 *
 * The network key comes from `ipNetwork`; a non-client sentinel is ignored and
 * never becomes a trusted source. Expired and over-cap rows archive in the same
 * transaction.
 */
export const recordTrustedSource = Effect.fn('recordTrustedSource')(function* ({
	userId,
	ipAddress,
	tx,
}: {
	userId: string
	ipAddress: string
	tx: Tx
}) {
	if (!isClientIpAddress(ipAddress)) return

	const evaluatedAt = yield* captureEvaluatedAt(tx)

	const [source] = yield* trustedSourcesQueries.upsertNetwork(
		{userId, network: ipNetwork(ipAddress), evaluatedAt},
		tx,
	)

	if (!source) return yield* Effect.die(new Error('Problem recording trusted source'))

	yield* trustedSourcesCascades
		.archiveManyExpiredAndExcessByUser({userId, recordedSourceId: source.id, evaluatedAt}, {tx})
		.pipe(Effect.catchTag('ArchiveNotFoundError', () => Effect.void))
})
