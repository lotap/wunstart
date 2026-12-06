import {createSelectSchema} from 'drizzle-orm/effect-schema'
import {Schema, Struct} from 'effect'

import {UUID, withNullDefault} from '#/db/helpers/validators.ts'
import {activeTable as activities} from '#/db/models/activities/schemas.ts'

import {banScopes} from './schemas.ts'

/// PRIMITIVES ///

const banScopesSelectPrimitive = createSelectSchema(banScopes)

export type BanScope = (typeof banScopesSelectPrimitive)['Type']

const activitiesSelectPrimitive = createSelectSchema(activities)

/** Decoded value of one ban target column; nullish means the target is absent. */
type TargetValue = string | bigint | null | undefined

/**
 * A target is present when it is neither null nor the optional network's
 * undefined. Nullable target columns decode to null; `ipNetwork` decodes to
 * undefined when the lookup is keyed by another column, so a strict `!== null`
 * would count the absent network as a target.
 */
const isPresent = (value: TargetValue) => value != null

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
			 * The activities column is NOT NULL, so it cannot default to null.
			 * A single-target lookup may be keyed by any other column, and then
			 * the network is absent rather than null.
			 */
			ipNetwork: (field) => Schema.optional(field),
			userId: (field) => field.pipe(withNullDefault),
			usersArchiveId: (field) => field.pipe(withNullDefault),
		}),
	)
	.check(
		Schema.makeFilter((val) => Object.values(val).some(isPresent), {
			message: 'ByManyTargets: at least one target must be present',
		}),
	)

export const BySingleTarget = ByManyTargets.check(
	Schema.makeFilter((val) => Object.values(val).filter(isPresent).length === 1, {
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
