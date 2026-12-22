import {createInsertSchema, createSelectSchema} from 'drizzle-orm/effect-schema'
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
	anchorEmail: Email,
	codeHash: Argon2Hash,
} satisfies RefinementsFor<typeof activeTable>

const insertPrimitive = createInsertSchema(activeTable, overrides)

const selectPrimitive = createSelectSchema(activeTable, overrides)

/// INSERT ///

export const Insert = insertPrimitive
	.mapFields(Struct.pick(['userId', 'anchorEmail', 'codeHash']))
	.mapFields(Struct.assign({evaluatedAt: DateValue}))

/** Restore’s final guarded re-arm selects one archived removal anchor for this user/code. */
export const RearmRestored = Schema.Struct({
	usersArchiveId: Schema.BigInt,
	userId: UUID,
	codeHash: Argon2Hash,
	evaluatedAt: DateValue,
})

/// SELECT ///

export const Select = selectPrimitive.mapFields(Struct.pick(['id']))

export const ByUser = selectPrimitive
	.mapFields(Struct.pick(['userId']))
	.mapFields(Struct.evolve({userId: () => UUID}))

export const ByAnchorEmail = selectPrimitive.mapFields(Struct.pick(['anchorEmail']))

export const WithCode = selectPrimitive.mapFields(Struct.pick(['id', 'codeHash']))

export const IncrementAttempts = Schema.Struct({
	id: UUID,
	codeHash: Argon2Hash,
	evaluatedAt: DateValue,
})

/// ARCHIVE ///

export const LiveArchiveByUsersArchiveId = Schema.Struct({
	usersArchiveId: Schema.BigInt,
	evaluatedAt: DateValue,
})

/// UPDATE ///

/** CAS on the code generation read before hashing, so only one resend rotates it. */
export const Rotate = selectPrimitive
	.mapFields(Struct.pick(['id', 'codeHash']))
	.mapFields(Struct.assign({nextCodeHash: Argon2Hash, evaluatedAt: DateValue}))

/// RETENTION ///

export const ByCutoff = Schema.Struct({
	cutoff: PGVerboseInterval,
	limit: PositiveInt,
})
