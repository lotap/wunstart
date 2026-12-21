import {ConfigProvider, DateTime, Effect, Layer} from 'effect'

import {
	CITY_MAX_LENGTH,
	COUNTRY_MAX_LENGTH,
	REGION_MAX_LENGTH,
	USER_AGENT_MAX_LENGTH,
} from '#/db/helpers/validators.ts'
import {authLayer} from '#/db/ops/auth/_auth-layer.ts'
import {generateAccessToken} from '#/db/ops/auth/tokens/_access-token.ts'
import {ANON_METADATA_COOKIE_CAPS, generateAnonToken} from '#/db/ops/auth/tokens/_anon-token.ts'
import {generateRefreshToken} from '#/db/ops/auth/tokens/_refresh-token.ts'
import {MAX_TOKEN_KEY_ID_BYTES, TOKEN_SECRETS_VERSION} from '#/lib/token-secrets.ts'

/**
 * Cookie-budget gate for the access, refresh, and Anon cookies.
 *
 * Browsers silently drop a cookie over ~4 KB, so an over-budget token would
 * break auth in a way that is hard to diagnose. This mints each token with
 * every capped field at its schema maximum and the maximum operator key id
 * ({@link MAX_TOKEN_KEY_ID_BYTES} serialized JWT `kid` header bytes, which the
 * parser caps regardless of character count), then asserts the serialized
 * cookie stays under the limit; it fails the check, never truncates a token at
 * request time. The Anon payload fills every capped metadata field at its max
 * length and uses `registered: false`, whose JSON literal is one byte longer
 * than `true`.
 *
 * This is the single-byte max-payload case, not a hard byte maximum for every
 * valid payload: multi-byte or JSON-escaped metadata values can exceed the
 * browser limit for a hostile client’s own Anon identity (owned by the
 * soft-budget caveat on `ANON_METADATA_COOKIE_CAPS`). The fill-map lockstep
 * catches new capped fields, not a new uncapped payload field; adding a
 * cookie-carried field remains a review-time budget obligation.
 *
 * Runs through `check:cookies` and the full `check` gate. Test secrets are
 * supplied in-process, so it needs no database or `.env` values.
 */

/** Browsers' practical per-cookie limit; a cookie at or over this is dropped. */
const COOKIE_SIZE_LIMIT_BYTES = 4096

/**
 * Worst-case bytes outside the token value: the longest production name,
 * `Expires`, `Path`, `HttpOnly`, `SameSite`, `Secure`, and a 253-byte `Domain`
 * for the opt-in shared-cookie case. Mirrors the option set written by
 * `_set-auth-cookies.ts` and `_set-anon-cookie.ts`; update it when an attribute
 * is added.
 */
const COOKIE_ENVELOPE_BUDGET_BYTES = 384

/** A max-length valid UUID; the schemas do not accept longer ids. */
const MAX_UUID = '00000000-0000-4000-8000-000000000000'

/** Longest IP spelling accepted by `IpAddress` (39 ASCII bytes). */
const MAX_IPV6 = '2001:0db8:85a3:0000:0000:8a2e:0370:7334'

/** The real refresh nonce is 32 random bytes encoded as base64url. */
const REFRESH_NONCE_LENGTH = 43

/** Longest operator key id allowed at the token-secrets boundary; its JWT `kid` header is not encrypted. */
const TEST_KEY_ID = 'k'.repeat(MAX_TOKEN_KEY_ID_BYTES)

/**
 * Max-length single-byte filler per capped Anon metadata field. `satisfies`
 * keeps this map in lockstep with `ANON_METADATA_COOKIE_CAPS`: adding a cap
 * fails typecheck until the script budgets its worst-case value too.
 */
const MAX_ANON_METADATA_FILL = {
	ipAddresses: MAX_IPV6,
	userAgents: 'a'.repeat(USER_AGENT_MAX_LENGTH),
	countries: 'X'.repeat(COUNTRY_MAX_LENGTH),
	cities: 'a'.repeat(CITY_MAX_LENGTH),
	regions: 'a'.repeat(REGION_MAX_LENGTH),
} satisfies Record<keyof typeof ANON_METADATA_COOKIE_CAPS, string>

const fillAnonMetadataCap = <K extends keyof typeof ANON_METADATA_COOKIE_CAPS>(key: K) =>
	Array.from({length: ANON_METADATA_COOKIE_CAPS[key]}, () => MAX_ANON_METADATA_FILL[key])

const MAX_ANON_METADATA = {
	ipAddresses: fillAnonMetadataCap('ipAddresses'),
	userAgents: fillAnonMetadataCap('userAgents'),
	countries: fillAnonMetadataCap('countries'),
	cities: fillAnonMetadataCap('cities'),
	regions: fillAnonMetadataCap('regions'),
} satisfies Record<keyof typeof ANON_METADATA_COOKIE_CAPS, string[]>

const TEST_SECRETS = JSON.stringify({
	version: TOKEN_SECRETS_VERSION,
	current: {kid: TEST_KEY_ID, secret: 'test-secret'},
	previous: [],
})

const configLayer = ConfigProvider.layer(
	ConfigProvider.fromUnknown({
		ACCESS_TOKEN_SECRETS: TEST_SECRETS,
		ANON_TOKEN_SECRETS: TEST_SECRETS,
		HASHER_SHARD_SECRET: 'test-hasher-shard-secret',
		REFRESH_GRACE_TOKEN_SECRETS: TEST_SECRETS,
		REFRESH_TOKEN_SECRETS: TEST_SECRETS,
	}),
)

const program = Effect.gen(function* () {
	const now = yield* DateTime.now

	const access = yield* generateAccessToken({
		userId: MAX_UUID,
		sessionId: MAX_UUID,
		sudoExpiresAt: DateTime.add(now, {minutes: 5}),
	})

	const refreshToken = yield* generateRefreshToken({
		exp: DateTime.add(now, {days: 30}),
		sessionId: MAX_UUID,
		generation: Number.MAX_SAFE_INTEGER,
		nonce: 'a'.repeat(REFRESH_NONCE_LENGTH),
	})

	const anon = yield* generateAnonToken({
		id: MAX_UUID,
		createdAt: now,
		...MAX_ANON_METADATA,
		registered: false,
	})

	return {accessToken: access.token, refreshToken, anonToken: anon.token}
})

type BudgetRow = {
	label: string
	tokenBytes: number
}

async function main() {
	try {
		const tokens = await Effect.runPromise(
			program.pipe(Effect.provide(authLayer.pipe(Layer.provide(configLayer)))),
		)

		const rows: BudgetRow[] = [
			{
				label: 'access',
				tokenBytes: Buffer.byteLength(tokens.accessToken),
			},
			{
				label: 'refresh',
				tokenBytes: Buffer.byteLength(tokens.refreshToken),
			},
			{label: 'anon', tokenBytes: Buffer.byteLength(tokens.anonToken)},
		]

		let exceeded = false

		console.log(
			`cookie budget: ${COOKIE_SIZE_LIMIT_BYTES} bytes per cookie (value + name + attributes)`,
		)

		for (const row of rows) {
			const total = row.tokenBytes + COOKIE_ENVELOPE_BUDGET_BYTES
			const headroom = COOKIE_SIZE_LIMIT_BYTES - total

			console.log(
				`${row.label.padEnd(28)} token ${String(row.tokenBytes).padStart(5)} + envelope ${COOKIE_ENVELOPE_BUDGET_BYTES} = ${String(total).padStart(5)}  headroom ${String(headroom).padStart(4)}`,
			)

			if (total >= COOKIE_SIZE_LIMIT_BYTES) exceeded = true
		}

		if (exceeded) {
			console.error('cookie budget exceeded')
			process.exitCode = 1
		}
	} catch (error) {
		console.error(error)
		process.exitCode = 1
	}
}

void main()
