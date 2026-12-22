import {createSelectSchema} from 'drizzle-orm/effect-schema'
import {Schema, Struct} from 'effect'

import type {RefinementsFor} from '#/db/helpers/types.ts'
import {
	Argon2Hash,
	DateValue,
	PGVerboseInterval,
	PositiveInt,
	UUID,
} from '#/db/helpers/validators.ts'
import {Email} from '#/isomorphic/validators.ts'

import {activeTable} from './schemas.ts'

/// PRIMITIVES ///

const overrides = {
	email: Email,
	codeHash: Argon2Hash,
} satisfies RefinementsFor<typeof activeTable>

const selectPrimitive = createSelectSchema(activeTable, overrides)

/// SELECT ///

export const Select = selectPrimitive.mapFields(Struct.pick(['id']))

export const ByUsersArchiveId = Schema.Struct({usersArchiveId: Schema.BigInt})

/// UPDATE ///

/** CAS on the code generation read before hashing, so only one resend rotates it. */
export const Rotate = selectPrimitive
	.mapFields(Struct.pick(['id', 'codeHash']))
	.mapFields(Struct.assign({nextCodeHash: Argon2Hash, evaluatedAt: DateValue}))

/** Target grant supplies the verified code that must still be active when the group closes. */
export const MarkRestored = Schema.Struct({
	usersArchiveId: Schema.BigInt,
	targetId: UUID,
	evaluatedAt: DateValue,
})

/// DELETE ///

export const ByCutoff = Schema.Struct({
	cutoff: PGVerboseInterval,
	limit: PositiveInt,
})
