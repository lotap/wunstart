import {sql} from 'drizzle-orm'

import {createPreparedQuery} from '#/db/helpers/query-fns.ts'
import {activeTable as trustedSources} from '#/db/models/trusted-sources/schemas.ts'
import {activeTable as users} from '#/db/models/users/schemas.ts'

import {ByUserEmailAndTrustedNetwork} from './validations.ts'

/**
 * User lookup for credential ops, including whether the request comes from a
 * live trusted source for the User. Callers pass the network key from
 * `ipNetwork`, the same key stored in `trusted_sources.network`; the
 * correlated lookup uses the `(userId, sourceKind, network)` unique index.
 * Session IP history is display/audit only and never answers this question.
 */
export const selectUserWithTrustedSourceByEmail = createPreparedQuery({
	vSchema: ByUserEmailAndTrustedNetwork,
	stmtFn: (qx) =>
		qx
			.select({
				id: users.id,
				email: users.email,
				passwordHash: users.passwordHash,
				authGeneration: users.authGeneration,
				hasTrustedSource: sql<boolean>`exists (
					SELECT 1 FROM ${trustedSources}
					WHERE ${trustedSources.userId} = ${users.id}
						AND ${trustedSources.sourceKind} = 'NETWORK'
						AND ${trustedSources.network} = ${sql.placeholder('network')}::cidr
						AND ${trustedSources.expiresAt} > now()
				)`.as('has_trusted_source'),
			})
			.from(users)
			.where(sql`lower(${users.email}) = lower(${sql.placeholder('email')})`)
			.limit(1)
			.prepare('trusted_sources_users_select_user_with_trusted_source_by_email'),
})
