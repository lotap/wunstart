import {Schema, SchemaTransformation} from 'effect'

import {RECOVERY_CODE_LENGTH} from '#/db/models/email-change-recoveries/consts.ts'
import {RESTORE_CODE_LENGTH} from '#/db/models/user-restore-grants/consts.ts'

/**
 * ASCII-only on purpose: under the `u` flag, `\w` Unicode-folds U+017F (long s)
 * to `s`, so an NFKC-normalizing mail provider could deliver one account string
 * to the same inbox as its ASCII spelling. Input is trimmed and lowercased
 * first, so Kelvin sign (U+212A) arrives here as ASCII `k`; everything still
 * non-ASCII is rejected.
 *
 * From: https://github.com/open-circle/valibot/blob/main/library/src/regex.ts
 */
const EMAIL_REGEX = /^[\w+-]+(?:\.[\w+-]+)*@[\da-z]+(?:[.-][\da-z]+)*\.[a-z]{2,}$/i

export const Email = Schema.String.pipe(
	// trim() to handle common input quirks with leading/trailing whitespace
	Schema.decode(SchemaTransformation.trim()),
	// always use lowercase for case-sensitive dedupe
	Schema.decode(SchemaTransformation.toLowerCase()),
	// https://errata.rfc-editor.org/eid1690/ specifies a max of 254 characters
	Schema.check(
		Schema.isMaxLength(254, {
			message: 'That email address is too long to be real. Double-check it?',
		}),
	),
	// match email pattern spec
	Schema.check(
		Schema.isPattern(EMAIL_REGEX, {
			message: 'That doesn’t look like a complete email address. Check for typos?',
		}),
	),
)

export const Password = Schema.String.pipe(
	/**
	 * Based on NIST guidelines https://pages.nist.gov/800-63-3/sp800-63b.html#5111-memorized-secret-authenticators
	 * May increase to 15 following new draft https://nvlpubs.nist.gov/nistpubs/SpecialPublications/NIST.SP.800-63B-4.2pd.pdf
	 */
	Schema.check(Schema.isMinLength(8, {message: 'Passwords need at least 8 characters.'})),
	/**
	 * NFC is required by RFC 8265’s OpaqueString profile and recommended by
	 * [NIST SP 800-63B-4](https://pages.nist.gov/800-63-4/sp800-63b.html).
	 * This schema and the Rust hasher both apply it: the layers must agree or
	 * every non-ASCII password stops verifying.
	 *
	 * [RFC 8265](https://www.rfc-editor.org/rfc/rfc8265)
	 */
	Schema.decode(
		SchemaTransformation.transform({
			decode: (s: string) => s.normalize('NFC'),
			encode: (s) => s,
		}),
	),
	/**
	 * 72 bytes is the max allowed by bcrypt. This project is set up to use argon2 by default,
	 * but some projects may need to use bcrypt to cut down on third-party packages
	 *
	 * It is also large enough to allow a 64 character passphrase while
	 * short enough to prevent [DoS attacks associated with long passwords](https://www.acunetix.com/vulnerabilities/web/long-password-denial-of-service/)
	 */
	Schema.check(
		Schema.makeFilter((s) => new TextEncoder().encode(s).length <= 72, {
			message: 'That password is too long to store. Try a shorter one.',
		}),
	),
)

export const Passcode = Schema.String.pipe(
	Schema.check(
		Schema.isPattern(/^\d{6}$/, {
			message: 'Passcodes are 6 digits — check the code we sent.',
		}),
	),
)

/** The emailed email-change recovery code. Distinct from a six-digit passcode. */
export const RecoveryCode = Schema.String.pipe(
	Schema.check(
		Schema.isPattern(new RegExp(`^\\d{${RECOVERY_CODE_LENGTH}}$`), {
			message: `That code should be ${RECOVERY_CODE_LENGTH} digits. Check the email we sent.`,
		}),
	),
)

/** The emailed account-reactivation code. Distinct from `RecoveryCode` and the six-digit passcode. */
export const RestoreCode = Schema.String.pipe(
	Schema.check(
		Schema.isPattern(new RegExp(`^\\d{${RESTORE_CODE_LENGTH}}$`), {
			message: `That code should be ${RESTORE_CODE_LENGTH} digits. Check the email we sent.`,
		}),
	),
)
