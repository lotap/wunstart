// Formatters for visitor timezones, built once per zone and shape.
//
// Constructing an `Intl.DateTimeFormat` loads locale data, so validation and
// date formatting for the same zone share one instance. Only valid zones reach
// the caches: an invalid zone throws during construction. Keys are lowercased
// ASCII spellings because Intl accepts IANA zone names case-insensitively, and
// the caches are capped so distinct accepted zones cannot grow isolate memory.

const MAX_CACHED_FORMATTERS = 256

const dateTimeFormatters = new Map<string, Intl.DateTimeFormat>()
const zoneNameFormatters = new Map<string, Intl.DateTimeFormat>()

/**
 * Case-insensitive key for ASCII zone identifiers. Other input keeps its raw
 * spelling so a Unicode case fold cannot alias an invalid value to a cached zone.
 */
const cacheKey = (timeZone: string) =>
	/^[\w+./:-]+$/.test(timeZone) ? timeZone.toLowerCase() : timeZone

const cachedFormatter = (
	cache: Map<string, Intl.DateTimeFormat>,
	timeZone: string,
	create: () => Intl.DateTimeFormat,
) => {
	const key = cacheKey(timeZone)
	const cached = cache.get(key)

	if (cached) return cached

	const formatter = create()

	if (cache.size >= MAX_CACHED_FORMATTERS) {
		const oldest = cache.keys().next().value

		if (oldest !== undefined) cache.delete(oldest)
	}

	cache.set(key, formatter)

	return formatter
}

/** Long date and short time, e.g. “September 3, 2025 at 2:14 PM”. */
export function dateTimeFormatter(timeZone: string): Intl.DateTimeFormat {
	return cachedFormatter(
		dateTimeFormatters,
		timeZone,
		() =>
			new Intl.DateTimeFormat('en-US', {
				dateStyle: 'long',
				timeStyle: 'short',
				timeZone,
			}),
	)
}

/** Short zone abbreviation, e.g. `EST`; the date/time styles cannot carry it. */
export function zoneNameFormatter(timeZone: string): Intl.DateTimeFormat {
	return cachedFormatter(
		zoneNameFormatters,
		timeZone,
		() => new Intl.DateTimeFormat('en-US', {timeZone, timeZoneName: 'short'}),
	)
}

/** Canonical zone spelling, or null when `Intl` rejects the zone. */
export function canonicalTimeZone(timeZone: string): string | null {
	try {
		const formatter = dateTimeFormatter(timeZone)

		/** Formatting catches engines that defer validation until use. */
		formatter.format(new Date())

		return formatter.resolvedOptions().timeZone
	} catch {
		return null
	}
}
