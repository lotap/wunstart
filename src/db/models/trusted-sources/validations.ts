import {createInsertSchema} from 'drizzle-orm/effect-schema'
import {Schema, Struct} from 'effect'

import {DateValue, UUID} from '#/db/helpers/validators.ts'

import {activeTable} from './schemas.ts'

/// PRIMITIVES ///

const insertPrimitive = createInsertSchema(activeTable)

/// INSERT ///

export const UpsertNetwork = insertPrimitive
	.mapFields(Struct.pick(['userId', 'network']))
	.mapFields(Struct.evolve({userId: () => UUID, network: () => Schema.String}))
	.mapFields(Struct.assign({evaluatedAt: DateValue}))

/// SELECT ///

export const ByUser = Schema.Struct({userId: UUID})

export const ByUserAndRecordedSourceId = Schema.Struct({
	userId: UUID,
	recordedSourceId: UUID,
	evaluatedAt: DateValue,
})
