import {DateTime, Effect, Schema, SchemaGetter, SchemaTransformation} from 'effect'

// From https://regex101.com/library/8d0bGE
const ARGON2_HASH_REGEX =
	/^\$argon2id\$v=(?:16|19)\$m=\d{1,10},t=\d{1,10},p=\d{1,3}(?:,keyid=[A-Za-z0-9+/]{0,11}(?:,data=[A-Za-z0-9+/]{0,43})?)?\$[A-Za-z0-9+/]{11,64}\$[A-Za-z0-9+/]{16,86}$/iu

export const Argon2Hash = Schema.String.check(Schema.isPattern(ARGON2_HASH_REGEX))

/** Lowercase hex SHA-256 digest, as stored for refresh-session nonces. */
const SHA256_HASH_REGEX = /^[a-f0-9]{64}$/u

export const Sha256Hash = Schema.String.check(Schema.isPattern(SHA256_HASH_REGEX))

/**
 * The IPv4/IPv6 subset of Postgres `inet` syntax this app accepts.
 *
 * These values are written to `inet` columns and used as ban/rate-limit keys,
 * so the validator must not accept a value the database rejects. The reverse is
 * allowed because rejection is fail-safe: `getRequestInfo` drops an unparseable
 * value, then resolves the socket or fails closed in production. The Valibot
 * regex this derives from allowed a link-local
 * zone (`fe80::1%eth0`) and embedded IPv4 with a leading zero
 * (`::ffff:1.2.3.04`); both are valid in other contexts but fail `inet` parsing,
 * turning a header value into a 500. This regex also rejects two `inet`-valid
 * forms, treating them as unknown rather than normalizing: pure IPv4 with
 * leading zeros, and dotted-tail IPv6 with only 5–6 explicit leading hextets
 * (`1:2:3:4:5::1.2.3.4`, `1:2:3:4:5:6:1.2.3.4`). The latter fall outside the
 * subset this regex covers.
 *
 * Derived from: https://github.com/open-circle/valibot/blob/main/library/src/regex.ts
 */
const IP_REGEX =
	/^(?:(?:[1-9]|1\d|2[0-4])?\d|25[0-5])(?:\.(?:(?:[1-9]|1\d|2[0-4])?\d|25[0-5])){3}$|^(?:(?:[\da-f]{1,4}:){7}[\da-f]{1,4}|(?:[\da-f]{1,4}:){1,7}:|(?:[\da-f]{1,4}:){1,6}:[\da-f]{1,4}|(?:[\da-f]{1,4}:){1,5}(?::[\da-f]{1,4}){1,2}|(?:[\da-f]{1,4}:){1,4}(?::[\da-f]{1,4}){1,3}|(?:[\da-f]{1,4}:){1,3}(?::[\da-f]{1,4}){1,4}|(?:[\da-f]{1,4}:){1,2}(?::[\da-f]{1,4}){1,5}|[\da-f]{1,4}:(?::[\da-f]{1,4}){1,6}|:(?:(?::[\da-f]{1,4}){1,7}|:)|::(?:f{4}(?::0{1,4})?:)?(?:(?:(?:[1-9]|1\d|2[0-4])?\d|25[0-5])\.){3}(?:(?:[1-9]|1\d|2[0-4])?\d|25[0-5])|(?:[\da-f]{1,4}:){1,4}:(?:(?:(?:[1-9]|1\d|2[0-4])?\d|25[0-5])\.){3}(?:(?:[1-9]|1\d|2[0-4])?\d|25[0-5]))$/iu

/**
 * Validation for ipv4/ipv6
 * Necessary because `createInsertSchema`/`createSelectSchema` don't automatically apply IP validation to inet columns.
 */
export const IpAddress = Schema.String.check(Schema.isPattern(IP_REGEX))
export const IpAddresses = Schema.Array(IpAddress)

/** Maximum user-agent length; the Anon cookie budget check uses it. */
export const USER_AGENT_MAX_LENGTH = 512

/**
 * Validation for user-agent strings
 * Capped to keep hostile/absent headers from bloating rows, anon token payloads, and activity logs
 */
export const UserAgent = Schema.String.check(
	Schema.isMinLength(1),
	Schema.isMaxLength(USER_AGENT_MAX_LENGTH),
)

export const UserAgents = Schema.Array(UserAgent)

/** Maximum geolocation country-code length; the Anon cookie budget check uses it. */
export const COUNTRY_MAX_LENGTH = 2

/**
 * Validation for geolocation country codes
 * Capped loosely because the source header varies by provider; defaults to
 * Cloudflare's `cf-ipcountry`, which also sends `T1` (Tor) and `XX` (unknown)
 */
export const Country = Schema.String.check(
	Schema.isMinLength(1),
	Schema.isMaxLength(COUNTRY_MAX_LENGTH),
)

export const Countries = Schema.Array(Country)

/** Maximum geolocation city length; the Anon cookie budget check uses it. */
export const CITY_MAX_LENGTH = 128

/** Maximum geolocation region length; the Anon cookie budget check uses it. */
export const REGION_MAX_LENGTH = 64

/**
 * Validations for geolocation city/region values
 * Capped loosely because the source headers vary by provider; default to Cloudflare's
 * `cf-ipcity` and `cf-region-code` from the visitor-location managed transform.
 * City names arrive UTF-8 (sometimes percent-encoded), so values can be longer than codes
 */
export const City = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(CITY_MAX_LENGTH))

export const Cities = Schema.Array(City)

export const Region = Schema.String.check(
	Schema.isMinLength(1),
	Schema.isMaxLength(REGION_MAX_LENGTH),
)

export const Regions = Schema.Array(Region)

const PG_VERBOSE_INTERVAL_REGEX =
	/^(?:@ )?(?:(?:\+|-)?infinity|(?:(?:\d+(?:\.\d+)?) (?:(?:mil(?:s?|lenni(?:um|a)))|(?:c(?:ent(?:ury|uries)?)?)|(?:dec(?:ade)?s?)|(?:y(?:(?:r|ear)s?)?)|(?:q(?:tr|uarter))|(?:mon(?:th)?s?)|(?:w(?:eeks?)?)|(?:d(?:ays?)?)|(?:h(?:(?:r|our)s?)?)|(?:m(?:in(?:ute)?s?)?)|(?:s(?:ec(?:ond)?s?)?)|(?:ms(?:ec(?:ond)?s?)?|millisecon(?:ds?)?)|(?:us(?:ec(?:ond)?s?)?|microsecon(?:ds?)?))(?:(?= \w) |$)){1,13}(?:ago)?)$/iu

/**
 * Validation for postgres intervals with verbose syntax
 * https://www.postgresql.org/docs/current/datatype-datetime.html#DATATYPE-INTERVAL-INPUT
 */
export const PGVerboseInterval = Schema.String.check(Schema.isPattern(PG_VERBOSE_INTERVAL_REGEX))

/** Convenience validation for UUIDs */
export const UUID = Schema.String.check(Schema.isUUID())

export const withNullDefault = <S extends Schema.Top>(schema: S) =>
	schema.pipe(Schema.withDecodingDefault<S>(Effect.succeed(null)))

/** Accept null or undefined, default to null on undefined */
export const NullishToNull = Schema.optional(Schema.Null).pipe(withNullDefault)

export const DateTimeUtcFromSeconds = Schema.Finite.pipe(
	Schema.check(Schema.isBetween({minimum: -8_640_000_000_000, maximum: 8_640_000_000_000})),
	Schema.decodeTo(
		Schema.DateTimeUtc,
		new SchemaTransformation.Transformation(
			SchemaGetter.transform((seconds) => DateTime.makeUnsafe(seconds * 1000)),
			SchemaGetter.transform((utc) => Math.floor(utc.epochMilliseconds / 1000)),
		),
	),
)

/** A valid JavaScript Date value. */
export const DateValue = Schema.Date

export const DateFromDateTimeUtc = Schema.DateTimeUtc.pipe(
	Schema.decodeTo(
		Schema.Date,
		new SchemaTransformation.Transformation(
			SchemaGetter.transform((utc) => DateTime.toDateUtc(utc)),
			SchemaGetter.transform((date) => DateTime.fromDateUnsafe(date)),
		),
	),
	Schema.check(
		Schema.makeFilter((date: Date) => {
			const ms = date.getTime()

			return Number.isFinite(ms) && Math.abs(ms) <= 8_640_000_000_000_000
		}),
	),
)

export const PositiveInt = Schema.Int.check(Schema.isGreaterThan(0))

export const NonNegativeInt = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

export const NonNegativeBigInt = Schema.BigInt.check(Schema.isGreaterThanOrEqualToBigInt(0n))
