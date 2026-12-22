import {createInsertSchema, createSelectSchema} from 'drizzle-orm/effect-schema'
import {Schema, Struct} from 'effect'

import type {RefinementsFor} from '#/db/helpers/types.ts'
import {Argon2Hash, PGVerboseInterval, PositiveInt, UUID} from '#/db/helpers/validators.ts'
import {Email} from '#/isomorphic/validators.ts'

import {activeTable} from './schemas.ts'

/// PRIMITIVES ///

const overrides = {
	email: Email,
	codeHash: Argon2Hash,
} satisfies RefinementsFor<typeof activeTable>

const insertPrimitive = createInsertSchema(activeTable, overrides)

const selectPrimitive = createSelectSchema(activeTable, overrides)

/// INSERT ///

/**
 * The current grant and, when the anchor was live, its anchor grant: one or
 * two entries per removal, sharing one usersArchiveId with up to one of each kind.
 */
export const InsertManyDistinctKinds = Schema.Array(
	insertPrimitive.mapFields(Struct.pick(['usersArchiveId', 'kind', 'email', 'codeHash'])),
).check(
	Schema.makeFilter(
		(grants) => {
			const [first] = grants

			if (!first) return false

			const kinds = new Set(grants.map((grant) => grant.kind))

			return (
				kinds.size === grants.length &&
				grants.every((grant) => grant.usersArchiveId === first.usersArchiveId)
			)
		},
		{
			message:
				'InsertManyDistinctKinds: grants must be a non-empty group for one usersArchiveId with up to one of each kind',
		},
	),
)

/// SELECT ///

export const Select = selectPrimitive.mapFields(Struct.pick(['id']))

export const ByUsersArchiveId = Schema.Struct({usersArchiveId: Schema.BigInt})

/// UPDATE ///

/** CAS on the code generation read before hashing, so only one resend rotates it. */
export const Rotate = selectPrimitive
	.mapFields(Struct.pick(['id', 'codeHash']))
	.mapFields(Struct.assign({nextCodeHash: Argon2Hash}))

/** Target grant supplies the verified code that must still be active when the group closes. */
export const MarkRestored = Schema.Struct({
	usersArchiveId: Schema.BigInt,
	targetId: UUID,
})

/// DELETE ///

export const ByCutoff = Schema.Struct({
	cutoff: PGVerboseInterval,
	limit: PositiveInt,
})
