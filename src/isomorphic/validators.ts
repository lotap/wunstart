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

const EMAIL_MAX_LENGTH = 254

/** Room for leading/trailing whitespace removed by trim; the 254-char check stays authoritative. */
const EMAIL_RAW_MAX_LENGTH = EMAIL_MAX_LENGTH + 32

const EMAIL_TOO_LONG_MESSAGE = 'That email address is too long to be real. Double-check it?'

export const Email = Schema.String.pipe(
	/** Reject pathological raw input before the transforms scan and copy it. */
	Schema.check(Schema.isMaxLength(EMAIL_RAW_MAX_LENGTH, {message: EMAIL_TOO_LONG_MESSAGE})),
	// trim() to handle common input quirks with leading/trailing whitespace
	Schema.decode(SchemaTransformation.trim()),
	// always use lowercase for case-sensitive dedupe
	Schema.decode(SchemaTransformation.toLowerCase()),
	// https://errata.rfc-editor.org/eid1690/ specifies a max of 254 characters
	Schema.check(Schema.isMaxLength(EMAIL_MAX_LENGTH, {message: EMAIL_TOO_LONG_MESSAGE})),
	// match email pattern spec
	Schema.check(
		Schema.isPattern(EMAIL_REGEX, {
			message: 'That doesn’t look like a complete email address. Check for typos?',
		}),
	),
)

const PASSWORD_MAX_BYTES = 72

/**
 * Raw guard before NFC/UTF-8 work: canonical decomposition of a 72-byte value
 * fits within 2× its byte limit in UTF-16 code units; the byte check stays authoritative.
 */
const PASSWORD_RAW_MAX_LENGTH = PASSWORD_MAX_BYTES * 2

const PASSWORD_TOO_LONG_MESSAGE = 'That password is too long to store. Try a shorter one.'

export const Password = Schema.String.pipe(
	/** Reject pathological raw input before the transforms scan and copy it. */
	Schema.check(Schema.isMaxLength(PASSWORD_RAW_MAX_LENGTH, {message: PASSWORD_TOO_LONG_MESSAGE})),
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
		Schema.makeFilter((s) => new TextEncoder().encode(s).length <= PASSWORD_MAX_BYTES, {
			message: PASSWORD_TOO_LONG_MESSAGE,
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
