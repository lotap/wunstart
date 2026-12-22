import {Effect} from 'effect'

import * as emailVerificationsCascades from '#/db/models/email-verifications/cascades.ts'
import {EMAIL_VERIFICATION_RETENTION_WINDOW} from '#/db/models/email-verifications/consts.ts'
import {createSystemOpsFn} from '#/db/ops/_create-ops-fn.ts'
import {extractPgCode} from '#/db/ops/_extract-pg-error.ts'
import {retryTransientDb} from '#/db/ops/_retry.ts'

/**
 * Rows archived per transaction. Bounds the transaction and `RETURNING`
 * buffer, so a daily run cannot grow with the backlog size; the same
 * convention as the other retention jobs.
 */
const RETENTION_BATCH_SIZE = 500

const _archiveExpiredEmailVerifications = Effect.fn('archiveExpiredEmailVerifications')(function* ({
	retentionWindow = EMAIL_VERIFICATION_RETENTION_WINDOW,
}: {
	retentionWindow?: string
}) {
	let archivedCount = 0
	let remaining = true

	while (remaining) {
		const archivedRows = yield* emailVerificationsCascades
			.archiveManyExpiredByCutoff({
				cutoff: retentionWindow,
				limit: RETENTION_BATCH_SIZE,
			})
			.pipe(
				retryTransientDb,
				Effect.catchTags({
					// No expired rows remain, or a concurrent archive/removal won the
					// race; stop this run and let the next daily run pick up the rest.
					ArchiveNotFoundError: () => Effect.succeed([]),
					ArchiveCountMismatchError: () => Effect.succeed([]),
					EffectDrizzleQueryError: (error) =>
						extractPgCode(error) === '23503' ? Effect.succeed([]) : Effect.fail(error),
				}),
			)

		archivedCount += archivedRows.length
		/** A short batch means nothing past the cutoff remains active */
		remaining = archivedRows.length === RETENTION_BATCH_SIZE
	}

	return {archivedCount}
})

/**
 * Archives expired `email_verifications` rows past
 * {@link EMAIL_VERIFICATION_RETENTION_WINDOW}, in batches, so abandoned or
 * exhausted verification intents do not accumulate in the active table.
 *
 * Triggered by the daily cron on Cloudflare Workers (see the `scheduled` handler in src/server.ts)
 * or run directly on other platforms (see src/scripts/archive-expired-email-verifications.ts).
 */
export const archiveExpiredEmailVerifications = createSystemOpsFn({
	fn: _archiveExpiredEmailVerifications,
	label: 'SYSTEM_ARCHIVE_EXPIRED_EMAIL_VERIFICATIONS',
})
