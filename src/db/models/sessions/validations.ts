import {createInsertSchema, createSelectSchema} from 'drizzle-orm/effect-schema'
import {Struct} from 'effect'

import type {RefinementsFor} from '#/db/helpers/types.ts'
import {
	Cities,
	Country,
	Countries,
	DateFromDateTimeUtc,
	DateValue,
	IpAddress,
	IpAddresses,
	Regions,
	Sha256Hash,
	UserAgent,
	UserAgents,
} from '#/db/helpers/validators.ts'

import {activeTable} from './schemas.ts'

/// PRIMITIVES ///

const overrides = {
	nonceHash: Sha256Hash,
	ipAddresses: IpAddresses,
	userAgents: UserAgents,
	countries: Countries,
	cities: Cities,
	regions: Regions,
	expiresAt: DateFromDateTimeUtc,
	graceExpiresAt: DateFromDateTimeUtc,
} satisfies RefinementsFor<typeof activeTable>

const insertPrimitive = createInsertSchema(activeTable, overrides)

const selectPrimitive = createSelectSchema(activeTable, overrides)

/// INSERT ///

export const Insert = insertPrimitive.mapFields(Struct.pick(['nonceHash', 'userId'])).mapFields(
	Struct.assign({
		ipAddress: IpAddress,
		userAgent: UserAgent,
		country: Country,
		cities: Cities,
		regions: Regions,
		evaluatedAt: DateValue,
	}),
)

/// SELECT ///

export const Select = selectPrimitive.mapFields(Struct.pick(['id']))

export const SelectWithEvaluatedAt = Select.mapFields(Struct.assign({evaluatedAt: DateValue}))

export const ByUser = selectPrimitive.mapFields(Struct.pick(['userId']))

/// UPDATE ///

/**
 * Compare-and-swap refresh rotation.
 * The predicate (expected hash + generation + revocation + expiry) is matched in SQL,
 * so a concurrent rotation makes the update match zero rows instead of last-writer-wins.
 */
export const Rotate = selectPrimitive
	.mapFields(Struct.pick(['id', 'refreshGeneration', 'graceToken']))
	.mapFields(
		Struct.assign({
			currentNonceHash: Sha256Hash,
			nextNonceHash: Sha256Hash,
			ipAddress: IpAddress,
			userAgent: UserAgent,
			country: Country,
			newCities: Cities,
			newRegions: Regions,
			evaluatedAt: DateValue,
		}),
	)
