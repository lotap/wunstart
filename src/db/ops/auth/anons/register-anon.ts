import {Effect} from 'effect'

import {appendUniqueBounded} from '#/db/helpers/array-fns.ts'
import * as anonQueries from '#/db/models/anons/queries.ts'
import {createOpsFn} from '#/db/ops/_create-ops-fn.ts'
import {
	generateAnonToken,
	ANON_METADATA_COOKIE_CAPS,
	type AnonTokenPayloadCustomClaims,
} from '#/db/ops/auth/tokens/_anon-token.ts'

const _registerAnon = Effect.fn('registerAnon')(function* ({
	anonTokenPayload,
	ipAddress,
	userAgent,
	country,
	city,
	region,
}: {
	anonTokenPayload: AnonTokenPayloadCustomClaims
	ipAddress: string
	userAgent: string
	country: string
	city: string | null
	region: string | null
}) {
	const metadata = {
		ipAddresses: appendUniqueBounded(
			anonTokenPayload.ipAddresses,
			ipAddress,
			ANON_METADATA_COOKIE_CAPS.ipAddresses,
		),
		userAgents: appendUniqueBounded(
			anonTokenPayload.userAgents,
			userAgent,
			ANON_METADATA_COOKIE_CAPS.userAgents,
		),
		countries: appendUniqueBounded(
			anonTokenPayload.countries,
			country,
			ANON_METADATA_COOKIE_CAPS.countries,
		),
		cities: appendUniqueBounded(anonTokenPayload.cities, city, ANON_METADATA_COOKIE_CAPS.cities),
		regions: appendUniqueBounded(
			anonTokenPayload.regions,
			region,
			ANON_METADATA_COOKIE_CAPS.regions,
		),
	}

	/**
	 * An unregistered token is stateless, so its id was never persisted or
	 * referenced. A saved stale token can replay an id whose registration was
	 * later archived; minting a fresh id on registration prevents resurrecting
	 * archived ids and old Anon-ban targets. Verification and other flows read
	 * the registered payload's id, so the row, returned token/payload, and
	 * logging all use the fresh id. `createdAt` stays the identity's birth and
	 * the metadata carries over.
	 */
	const {token, payload} = yield* generateAnonToken({
		...metadata,
		createdAt: anonTokenPayload.createdAt,
		registered: true,
	})

	yield* anonQueries.insert({
		...metadata,
		id: payload.id,
		tokenCreatedAt: payload.createdAt,
	})

	return {
		token,
		payload,
		logging: {anonId: payload.id},
	}
})

export const registerAnon = createOpsFn({
	fn: _registerAnon,
	label: 'AUTH_ANONS_REGISTER_ANON',
})
