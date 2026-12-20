/**
 * A uniformly distributed numeric code, zero-padded to `digits`.
 *
 * Rejection sampling keeps the draw unbiased: 2^32 is not divisible by
 * `10 ** digits`, so samples from the trailing partial cycle are redrawn
 * instead of folded into the leading digits. Rejecting non-integer, `< 1`, or
 * too-large `digits` (`10 ** digits > 2 ** 32`) prevents a non-draining draw
 * bound. Every emailed code in the auth module uses this so the passcode and
 * recovery-code draws cannot drift apart.
 */
export const generateNumericCode = (digits: number): string => {
	const codeLimit = 10 ** digits

	if (!Number.isInteger(digits) || digits < 1 || codeLimit > 2 ** 32)
		throw new Error(
			`generateNumericCode: digits must be an integer >= 1 with 10 ** digits <= 2 ** 32, got ${digits}`,
		)

	const unbiasedBound = 2 ** 32 - (2 ** 32 % codeLimit)
	const buffer = new Uint32Array(1)

	const nextDraw = () => {
		crypto.getRandomValues(buffer)

		return buffer[0]
	}

	let draw = nextDraw()

	while (draw === undefined || draw >= unbiasedBound) draw = nextDraw()

	return (draw % codeLimit).toString().padStart(digits, '0')
}
