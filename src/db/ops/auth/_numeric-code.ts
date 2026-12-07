/**
 * A uniformly distributed numeric code, zero-padded to `digits`.
 *
 * Rejection sampling keeps the draw unbiased: 2^32 is not divisible by
 * `10 ** digits`, so samples from the trailing partial cycle are redrawn
 * instead of folded into the leading digits. Every emailed code in the auth
 * module uses this so the passcode and recovery-code draws cannot drift apart.
 */
export const generateNumericCode = (digits: number): string => {
	const codeLimit = 10 ** digits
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
