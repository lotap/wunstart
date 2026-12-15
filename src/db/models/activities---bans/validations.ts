import {createSelectSchema} from 'drizzle-orm/effect-schema'
import {Predicate, Schema, Struct} from 'effect'

import {UUID, withNullDefault} from '#/db/helpers/validators.ts'
import {activeTable as activities} from '#/db/models/activities/schemas.ts'

import {banScopes} from './schemas.ts'

/// PRIMITIVES ///

const banScopesSelectPrimitive = createSelectSchema(banScopes)

export type BanScope = (typeof banScopesSelectPrimitive)['Type']

const activitiesSelectPrimitive = createSelectSchema(activities)

/// SELECT ///

export const ByManyTargets = activitiesSelectPrimitive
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
	.check(
		Schema.makeFilter((val) => Object.values(val).some(Predicate.isNotNull), {
			message: 'ByManyTargets: at least one target must be present',
		}),
	)

export const BySingleTarget = ByManyTargets.check(
	Schema.makeFilter((val) => Object.values(val).filter(Predicate.isNotNull).length === 1, {
		message: 'BySingleTarget: exactly one target must be present',
	}),
)

/// UPDATE ///

export const UpdateBansForArchivedActivities = Schema.Struct({
	activityIds: Schema.Array(UUID),
	archiveIds: Schema.Array(Schema.BigInt),
}).check(
	Schema.makeFilter(({activityIds, archiveIds}) => activityIds.length === archiveIds.length, {
		message: 'UpdateBansForArchivedActivities: activityIds and archiveIds must be index-aligned',
	}),
)
