import {createInsertSchema, createSelectSchema} from 'drizzle-orm/effect-schema'
import {Schema, Struct} from 'effect'

import {DateValue, PGVerboseInterval, PositiveInt} from '#/db/helpers/validators.ts'

import {activeTable, attemptScopes} from './schemas.ts'

/// PRIMITIVES ///

const insertPrimitive = createInsertSchema(activeTable)

const attemptScopesSelectPrimitive = createSelectSchema(attemptScopes)

/** The counted presentation kinds, as the enum's own value union */
export type AttemptScope = (typeof attemptScopesSelectPrimitive)['Type']

/// INSERT ///

export const ByScopeAndTarget = insertPrimitive
	.mapFields(Struct.pick(['scope', 'target']))
	.mapFields(
		Struct.evolve({
			target: () => Schema.String.check(Schema.isMaxLength(255)),
		}),
	)

export const Upsert = insertPrimitive
	.mapFields(Struct.pick(['scope', 'target']))
	.mapFields(
		Struct.evolve({
			/** Attempt targets are capped at 255 characters. */
			target: () => Schema.String.check(Schema.isMaxLength(255)),
		}),
	)
	.mapFields(
		Struct.assign({
			window: PGVerboseInterval,
			allowance: PositiveInt,
			evaluatedAt: DateValue,
		}),
	)

/// DELETE ///

export const ByCutoff = Schema.Struct({
	cutoff: PGVerboseInterval,
	limit: PositiveInt,
})
