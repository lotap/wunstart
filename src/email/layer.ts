import {Config, Effect, Layer, Schema, Schedule} from 'effect'

import {EmailConfig, EmailSendError, EmailService} from './service.ts'
import type {EmailMessage} from './service.ts'
import {BrevoEmail, brevoLayer} from './transports/brevo.ts'
import {
	devTransports,
	emailDefaults,
	TRANSPORT_SLOTS,
	transports,
	type DevTransportName,
	type TransportName,
} from './transports/registry.ts'
import {SendEmail, sendEmailLayer} from './transports/send-email.ts'

type EmailLayer = Layer.Layer<
	EmailService,
	Config.ConfigError | EmailLayerBuildError | EmailTransportConfigError
>

/** Dev-only layer-build failure: the mailpit transport module failed to load */
class EmailLayerBuildError extends Schema.TaggedError<
	EmailLayerBuildError,
	{readonly brand: unique symbol}
>()('EmailLayerBuildError', {message: Schema.String, cause: Schema.Defect()}) {}

/** The slot variables select a transport that is not usable on this stage. */
class EmailTransportConfigError extends Schema.TaggedError<
	EmailTransportConfigError,
	{readonly brand: unique symbol}
>()('EmailTransportConfigError', {message: Schema.String}) {}

const isTransport = (name: string): name is TransportName => Object.hasOwn(transports, name)

const isDevTransport = (name: string): name is DevTransportName =>
	Object.hasOwn(devTransports, name)

/**
 * The failure reported once every transport in the chain has been tried.
 * Identity fields come from the last real send attempt (config skips are not
 * attempts); the kind is the honest aggregate: any ambiguous hop means
 * acceptance somewhere is unknown, an all-config chain means nothing was ever
 * sent, otherwise every hop provably refused before acceptance.
 */
const exhaustedFailure = (failures: readonly EmailSendError[]): EmailSendError => {
	const attempts = failures.filter((failure) => failure.kind !== 'config')
	const last = attempts[attempts.length - 1] ?? failures[failures.length - 1]

	return new EmailSendError({
		transport: last?.transport ?? 'sendemail',
		code: last?.code ?? 'chain-empty',
		kind:
			last?.kind === 'config'
				? 'config'
				: attempts.some((failure) => failure.kind === 'ambiguous')
					? 'ambiguous'
					: 'transient',
		message:
			failures
				.map((failure) => `${failure.transport} [${failure.kind}]: ${failure.message}`)
				.join('; ') || 'the fallback chain had no transports',
	})
}

const tryProviders = (
	chain: readonly TransportName[],
	senders: Record<TransportName, (message: EmailMessage) => Effect.Effect<void, EmailSendError>>,
	failures: readonly EmailSendError[],
	message: EmailMessage,
): Effect.Effect<void, EmailSendError> => {
	const [head, ...rest] = chain

	if (head === undefined) return Effect.fail(exhaustedFailure(failures))

	return senders[head](message).pipe(
		// A refused message stays refused; no other transport will take it
		Effect.catchIf(
			(error) => error.kind !== 'rejected',
			// Config, transient, or ambiguous failures say nothing about the next
			// transport, so keep trying
			(error) => tryProviders(rest, senders, [...failures, error], message),
		),
	)
}

const emailServiceLayer = (chain: readonly TransportName[]): EmailLayer =>
	Layer.provide(
		Layer.provide(
			Layer.effect(
				EmailService,
				Effect.gen(function* () {
					const sendEmail = yield* SendEmail
					const brevo = yield* BrevoEmail
					const {from, appUrl} = yield* EmailConfig

					const senders = {
						sendemail: (message: EmailMessage) => sendEmail.send(message),
						brevo: (message: EmailMessage) => brevo.send(message),
					} satisfies Record<
						TransportName,
						(message: EmailMessage) => Effect.Effect<void, EmailSendError>
					>

					return EmailService.of({
						from,
						appUrl,
						send: Effect.fn('EmailService.send')((message: EmailMessage) =>
							tryProviders(chain, senders, [], message).pipe(
								/**
								 * One whole-chain retry after a brief pause, and only when
								 * every hop provably did not accept the message (config skips
								 * or transient refusals aggregate to kind 'transient'). An
								 * ambiguous or rejected outcome is never re-sent: without proof
								 * of non-acceptance, a retry risks double delivery.
								 */
								Effect.retry({
									times: 1,
									schedule: Schedule.spaced('250 millis'),
									while: (error) => error.kind === 'transient',
								}),
							),
						),
					})
				}),
			),
			Layer.mergeAll(sendEmailLayer, brevoLayer),
		),
		EmailConfig.layer,
	)

const buildEmailLayer = (chain: readonly TransportName[]): EmailLayer =>
	emailServiceLayer([...new Set(chain)])

const configError = (message: string) => new EmailTransportConfigError({message})

/**
 * Read the three fixed slots in order: the primary is required and empty
 * optional slots stay out of the chain. Empty slots remain in the intermediate
 * result so an empty primary cannot shift a secondary into the primary
 * position. Defaults come from the registry, so a stage's default transport is
 * declared once.
 */
const slotValues = (defaults: Partial<Record<(typeof TRANSPORT_SLOTS)[number]['slot'], string>>) =>
	Effect.forEach(TRANSPORT_SLOTS, ({slot, env}) =>
		Config.String(env).pipe(
			Config.withDefault(defaults[slot] ?? ''),
			Effect.map((value) => value.trim()),
		),
	)

const makeEmailLayer = (dev: boolean): EmailLayer =>
	Layer.unwrap(
		Effect.gen(function* () {
			const values = yield* slotValues(dev ? emailDefaults.dev : emailDefaults.deployed)
			const primary = values[0]

			if (primary === '') {
				return yield* configError('EMAIL_TRANSPORT_PRIMARY is required')
			}

			const names = values.filter((value) => value !== '')

			if (dev && primary === 'mailpit') {
				if (names.length > 1) {
					return yield* configError('mailpit is the whole local service; clear the other slots')
				}

				const {mailpitLayer} = yield* Effect.tryPromise({
					try: () => import('./transports/mailpit.ts'),
					catch: (cause: unknown) =>
						new EmailLayerBuildError({
							message: 'Failed to load the mailpit email transport.',
							cause,
						}),
				})

				return Layer.provide(mailpitLayer, EmailConfig.layer)
			}

			const chain: TransportName[] = []

			for (const name of names) {
				if (name === 'mailpit') {
					return yield* configError('mailpit may only be the primary transport')
				}

				if (!isTransport(name)) {
					if (isDevTransport(name)) {
						return yield* configError(`${name} is a local-only email transport`)
					}

					return yield* configError(`unknown email transport: ${name}`)
				}

				if (chain.includes(name)) {
					return yield* configError('email transport slots must be distinct')
				}

				chain.push(name)
			}

			return buildEmailLayer(chain)
		}),
	)

export const emailLayer = makeEmailLayer(import.meta.env.DEV)
