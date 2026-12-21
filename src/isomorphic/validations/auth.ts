/**
 * Convention: one export per distinct input shape. Flows with identical shapes
 * share an export (sign-in and sign-up both use `EmailPasscodeCredentials`);
 * a flow gets its own export only when its shape is actually different or
 * expected to diverge
 */

import {Schema} from 'effect'

import {Email, Passcode, Password, RecoveryCode, RestoreCode} from '#/isomorphic/validators.ts'

export const PasscodeCredentials = Schema.Struct({
	passcode: Passcode,
})

export const PasswordCredentials = Schema.Struct({
	password: Password,
})

export const EmailCredentials = Schema.Struct({
	email: Email,
})

export const EmailPasscodeCredentials = Schema.Struct({
	email: Email,
	passcode: Passcode,
})

/**
 * Email change adds an explicit session policy to the passcode proof, so a
 * client cannot keep other sessions by forgetting the field.
 */
export const EmailChangeCredentials = Schema.Struct({
	email: Email,
	passcode: Passcode,
	signOutOtherSessions: Schema.Boolean,
})

export const EmailPasswordCredentials = Schema.Struct({
	email: Email,
	password: Password,
})

/**
 * Signed-out email-change recovery. The email is the anchor’s address, which
 * may no longer be on any account, and the code is the recovery code.
 */
export const EmailChangeRecoveryCredentials = Schema.Struct({
	email: Email,
	code: RecoveryCode,
})

/** The restore grant id is the public handle; the restore page never asks for the email */
export const RestoreGrantId = Schema.String.check(Schema.isUUID())

/** Signed-out user restore: grant handle plus the reactivation code from the removal notice. */
export const RestoreUserCredentials = Schema.Struct({
	grantId: RestoreGrantId,
	code: RestoreCode,
})

/** Signed-out resend for one restore grant. */
export const RestoreGrantCredentials = Schema.Struct({
	grantId: RestoreGrantId,
})

const RequestPasscodeOriginator = Schema.Literals(['sign-up', 'sign-in'])

/** `reverify` and `email-change` are internal signed-in intents, never public input. */
export const PasscodeIntent = Schema.Literals(['sign-up', 'sign-in', 'reverify', 'email-change'])

/** Anonymous code request. Intent selects email copy; never gates delivery */
export const EmailPasscodeIntentCredentials = Schema.Struct({
	email: Email,
	intent: RequestPasscodeOriginator,
})

/**
 * Password change always states the session policy explicitly: the client sends
 * `false` when its sign-out checkbox is not shown, so omission fails validation
 * rather than silently retaining other sessions.
 */
export const PasswordChangeCredentials = Schema.Struct({
	password: Password,
	signOutOtherSessions: Schema.Boolean,
})
