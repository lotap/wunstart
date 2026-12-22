import {createInsertSchema, createSelectSchema} from 'drizzle-orm/effect-schema'
import {Effect, Schema, Struct} from 'effect'

import {NonNegativeBigInt, PositiveInt, UUID, withNullDefault} from '#/db/helpers/validators.ts'

import {PENALTY_INTERVAL_INITIAL_SECONDS} from './consts.ts'
import {activeTable} from './schemas.ts'

/// PRIMITIVES ///

const insertPrimitive = createInsertSchema(activeTable)

const selectPrimitive = createSelectSchema(activeTable)

const PenaltySeconds = Schema.optional(PositiveInt).pipe(
	Schema.withDecodingDefault(Effect.succeed(PENALTY_INTERVAL_INITIAL_SECONDS)),
)

/// INSERT ///

const insertBaseVariant = insertPrimitive
	.mapFields(Struct.omit(['id', 'createdAt', 'expiresAt', 'updatedAt']))
	.mapFields(
		Struct.evolve({
			activitiesArchiveIds: (field) =>
				Schema.mutable(field).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
			activityIds: (field) =>
				Schema.mutable(field).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
			anonId: (field) => field.pipe(withNullDefault),
			anonsArchiveId: (field) => field.pipe(withNullDefault),
			failedCredential: (field) => field.pipe(withNullDefault),
			ipNetwork: (field) => field.pipe(withNullDefault),
			userId: (field) => field.pipe(withNullDefault),
			usersArchiveId: (field) => field.pipe(withNullDefault),
			totalWeight: (field) =>
				field
					.pipe(Schema.withDecodingDefault(Effect.succeed(BigInt(0))))
					.check(
						Schema.makeFilter((value: bigint | undefined) => value === undefined || value >= 0n),
					),
		}),
	)
	.mapFields(Struct.assign({penaltySeconds: PenaltySeconds}))

export const Insert = Schema.Union([
	insertBaseVariant.mapFields(
		Struct.evolve({
			scope: () => Schema.Literal('ANON'),
			anonId: () => UUID,
		}),
	),
	insertBaseVariant.mapFields(
		Struct.evolve({
			scope: () => Schema.Literal('ARCHIVED_ANON'),
			anonsArchiveId: () => Schema.BigInt,
		}),
	),
	insertBaseVariant.mapFields(
		Struct.evolve({
			scope: () => Schema.Literal('FAILED_CREDENTIAL'),
			failedCredential: () => Schema.String.check(Schema.isMaxLength(255)),
		}),
	),
	insertBaseVariant.mapFields(
		Struct.evolve({
			scope: () => Schema.Literal('IP_ADDRESS'),
			/** The network is the target and the only IP value a ban carries */
			ipNetwork: () => Schema.String,
		}),
	),
	insertBaseVariant.mapFields(
		Struct.evolve({
			scope: () => Schema.Literal('USER'),
			userId: () => UUID,
		}),
	),
	insertBaseVariant.mapFields(
		Struct.evolve({
			scope: () => Schema.Literal('ARCHIVED_USER'),
			usersArchiveId: () => Schema.BigInt,
		}),
	),
])

export const InsertMany = Schema.Array(Insert)

export const InsertOrMergeMany = Schema.Struct({
	bans: InsertMany,
	activityWeight: NonNegativeBigInt,
})

/// SELECT ///

export const Select = selectPrimitive.mapFields(Struct.pick(['id']))

export const LockMany = Schema.Struct({
	ids: Schema.Array(UUID),
}).check(
	Schema.makeFilter(({ids}) => ids.length > 0, {
		message: 'LockMany: ids must not be empty',
	}),
)

/** One serialized ban target key for the logging transaction’s advisory lock. */
export const LockTarget = Schema.Struct({
	key: Schema.String.check(Schema.isMinLength(1)),
})

/// UPDATE ///

export const ExtendMany = Schema.Struct({
	ids: Schema.Array(UUID),
	activityId: UUID,
	weightDelta: NonNegativeBigInt,
}).check(
	Schema.makeFilter(({ids}) => ids.length > 0, {
		message: 'ExtendBans: ids must not be empty',
	}),
)
