import {createInsertSchema, createSelectSchema} from 'drizzle-orm/effect-schema'
import {Predicate, Schema, Struct} from 'effect'

import {UUID, withNullDefault} from '#/db/helpers/validators.ts'
import {activeTable as activities} from '#/db/models/activities/schemas.ts'

import {activeTable, attributedBanScopes, banScopes} from './schemas.ts'

/// PRIMITIVES ///

const banScopesSelectPrimitive = createSelectSchema(banScopes)

export type BanScope = (typeof banScopesSelectPrimitive)['Type']

const attributedBanScopesSelectPrimitive = createSelectSchema(attributedBanScopes)

export type AttributedBanScope = (typeof attributedBanScopesSelectPrimitive)['Type']

const activityScopesInsertPrimitive = createInsertSchema(activeTable)

const activitiesSelectPrimitive = createSelectSchema(activities)

/// INSERT ///

export const InsertManyActivityBanScopes = Schema.Array(
	activityScopesInsertPrimitive.mapFields(Struct.pick(['activityId', 'scope'])),
).check(
	Schema.makeFilter((rows) => rows.length > 0, {
		message: 'InsertManyActivityBanScopes: at least one activity scope row is required',
	}),
)

/// SELECT ///

const activityTargetsBase = activitiesSelectPrimitive
	.mapFields(
		Struct.pick([
			'anonId',
			'anonsArchiveId',
			'failedCredential',
			'ipNetwork',
			'userId',
			'usersArchiveId',
		]),
	)
	.mapFields(
		Struct.evolve({
			anonId: (field) => field.pipe(withNullDefault),
			anonsArchiveId: (field) => field.pipe(withNullDefault),
			failedCredential: (field) => field.pipe(withNullDefault),
			/**
			 * The column is NOT NULL in activities, so add null for non-network
			 * lookups; withNullDefault supplies it when the key is omitted.
			 */
			ipNetwork: (field) => Schema.NullOr(field).pipe(withNullDefault),
			userId: (field) => field.pipe(withNullDefault),
			usersArchiveId: (field) => field.pipe(withNullDefault),
		}),
	)

/**
 * Presence checks must read only target fields: mapping additional fields
 * (like `lookbackMs`) onto the struct must not make every value look present.
 */
const activityTargetValues = (val: {
	anonId: unknown
	anonsArchiveId: unknown
	failedCredential: unknown
	ipNetwork: unknown
	userId: unknown
	usersArchiveId: unknown
}) => [
	val.anonId,
	val.anonsArchiveId,
	val.failedCredential,
	val.ipNetwork,
	val.userId,
	val.usersArchiveId,
]

const atLeastOneTarget = (schemaName: string) =>
	Schema.makeFilter(
		(val: Parameters<typeof activityTargetValues>[0]) =>
			activityTargetValues(val).some(Predicate.isNotNull),
		{message: `${schemaName}: at least one target must be present`},
	)

export const ByManyActivityTargets = activityTargetsBase.check(
	atLeastOneTarget('ByManyActivityTargets'),
)

export const BySingleActivityTarget = ByManyActivityTargets.check(
	Schema.makeFilter(
		(val: Parameters<typeof activityTargetValues>[0]) =>
			activityTargetValues(val).filter(Predicate.isNotNull).length === 1,
		{message: 'BySingleActivityTarget: exactly one target must be present'},
	),
)

export const ByManyActivityTargetsLookback = activityTargetsBase
	.mapFields(Struct.assign({lookbackMs: Schema.Finite.check(Schema.isGreaterThan(0))}))
	.check(atLeastOneTarget('ByManyActivityTargetsLookback'))

/// UPDATE ///

export const ByActivityAndArchiveIds = Schema.Struct({
	activityIds: Schema.Array(UUID),
	archiveIds: Schema.Array(Schema.BigInt),
}).check(
	Schema.makeFilter(({activityIds, archiveIds}) => activityIds.length === archiveIds.length, {
		message: 'ByActivityAndArchiveIds: activityIds and archiveIds must be index-aligned',
	}),
)
