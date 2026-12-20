import {Config, Context, Effect, Layer, Schema} from 'effect'

import {TEMPLATE_EMAIL_FROM} from './transports/registry.ts'

export type EmailMessage = {
	to: string
	subject: string
	html: string
	text: string
}

/**
 * How a send failure relates to delivery:
 *
 * - `config`: the transport is unusable before sending (missing key/binding).
 *   Nothing was sent, so the fallback chain skips it for free.
 * - `transient`: the provider definitively refused before acceptance and may
 *   accept later (rate limits). Retrying cannot duplicate delivery.
 * - `rejected`: the message can never be accepted as-is — the provider
 *   permanently refused it (4xx validation/auth-of-message failures), or a
 *   pre-send policy guard refused it. No transport will take it.
 * - `ambiguous`: outcome unknown. The message may have been accepted
 *   (network failure mid-flight, 5xx). Re-sending risks duplicates.
 */
export const EmailFailureKind = Schema.Literals(['config', 'transient', 'ambiguous', 'rejected'])

export type EmailFailureKind = Schema.Schema.Type<typeof EmailFailureKind>

export class EmailSendError extends Schema.TaggedError<
	EmailSendError,
	{readonly brand: unique symbol}
>()('EmailSendError', {
	transport: Schema.String,
	code: Schema.String,
	kind: EmailFailureKind,
	message: Schema.String,
}) {}

/** A notification template failed to render. No send was ever attempted */
export class EmailRenderError extends Schema.TaggedError<
	EmailRenderError,
	{readonly brand: unique symbol}
>()('EmailRenderError', {
	message: Schema.String,
}) {}

/** Wraps an unknown template/render failure as the email module's tagged render error. */
export const toEmailRenderError = (cause: unknown) =>
	new EmailRenderError({
		message: cause instanceof Error ? cause.message : String(cause),
	})

/**
 * Network-level failures cannot rule out provider-side acceptance, so unknown
 * errors are tagged `ambiguous`, the honest default. Transports that know
 * more (an HTTP status, a missing key) construct `EmailSendError` directly.
 */
export const toEmailSendError = (transport: string, cause: unknown): EmailSendError =>
	new EmailSendError({
		transport,
		code: errorCode(cause),
		kind: 'ambiguous',
		message: cause instanceof Error ? cause.message : String(cause),
	})

/** `href`/`src` attribute in the HTML the renderer emits */
const EMAIL_URL_ATTRIBUTE = /\s(?:href|src)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi

const appOrigin = (appUrl: string): string | null => {
	try {
		const {origin, protocol} = new URL(appUrl.replace(/\/+$/, ''))

		return protocol === 'http:' || protocol === 'https:' ? origin : null
	} catch {
		return null
	}
}

const isFromOrigin = (url: string, origin: string): boolean => {
	try {
		return new URL(url).origin === origin
	} catch {
		return false
	}
}

/**
 * Checks that every `href`/`src` attribute in rendered mail resolves to the
 * origin of `APP_URL`. Relative URLs, foreign origins, and a `<base>` tag are
 * rejected before a transport can send the message.
 *
 * This regex boundary covers `href`/`src` attributes only: other carriers such
 * as `srcset`, CSS `url()`, `poster`, or meta refresh are outside the check,
 * because a regex cannot parse them reliably. Revisit with a real parser only
 * if a template needs another carrier. Returns the error to fail with, or
 * `null` when the checked attributes are safe.
 */
export const emailUrlViolation = (
	html: string,
	appUrl: string,
	transport: string,
): EmailSendError | null => {
	const expectedOrigin = appOrigin(appUrl)

	if (expectedOrigin === null)
		return new EmailSendError({
			transport,
			code: 'APP_URL',
			kind: 'rejected',
			message: 'APP_URL must be an absolute http(s) URL',
		})

	if (/<base\b/i.test(html))
		return new EmailSendError({
			transport,
			code: 'base-tag',
			kind: 'rejected',
			message: 'email includes a <base> tag',
		})

	for (const match of html.matchAll(EMAIL_URL_ATTRIBUTE)) {
		const url = match[1] ?? match[2] ?? match[3] ?? ''

		if (isFromOrigin(url, expectedOrigin)) continue

		return new EmailSendError({
			transport,
			code: 'url-origin',
			kind: 'rejected',
			message: `email URL ${url} is not from APP_URL`,
		})
	}

	return null
}

const errorCode = (cause: unknown): string => {
	if (!(cause instanceof Error)) return ''
	// SAFETY: Node-style errors attach a `code` property the Error interface does
	// not declare; reading it is diagnostic only and re-validated as a string.
	const {code} = cause as {code?: unknown}

	return Schema.is(Schema.String)(code) ? code : ''
}

/**
 * Sender and public origin. `APP_URL` resolves the wordmark and the sign-up
 * address and gates every rendered `href`/`src`, so production must set it to
 * the deployed origin.
 */
export class EmailConfig extends Context.Service<
	EmailConfig,
	{
		readonly from: string
		readonly appUrl: string
	}
>()('EmailConfig') {
	static readonly layer = Layer.effect(
		EmailConfig,
		Effect.gen(function* () {
			return EmailConfig.of({
				from: yield* Config.String('EMAIL_FROM').pipe(Config.withDefault(TEMPLATE_EMAIL_FROM)),
				appUrl: yield* Config.String('APP_URL').pipe(Config.withDefault('http://localhost:3000')),
			})
		}),
	)
}

export class EmailService extends Context.Service<
	EmailService,
	{
		readonly from: string
		/** Public app URL used to build and validate absolute content URLs; delivery never reads request headers */
		readonly appUrl: string
		send: (message: EmailMessage) => Effect.Effect<void, EmailSendError>
	}
>()('EmailService') {}
