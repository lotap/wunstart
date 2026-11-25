import * as Cloudflare from '@alchemy.run/cloudflare'
import * as Config from 'effect/Config'
import * as Effect from 'effect/Effect'

import {
	devTransports,
	emailDefaults,
	TEMPLATE_EMAIL_FROM,
	TRANSPORT_SLOTS,
	transports,
	type DevTransportName,
	type TransportName,
	type TransportSlot,
} from '#/email/transports/registry.ts'

/**
 * One line per provider, keyed exactly like the registry. `satisfies` makes a
 * registry entry a type error until it has an env map here; Alchemy needs
 * literal keys to infer `WebsiteEnv`, so this cannot be built at runtime.
 */
const providerEnv = {
	sendemail: {},
	brevo: {BREVO_API_KEY: Config.Redacted('BREVO_API_KEY')},
} satisfies Record<TransportName, Readonly<Record<string, ReturnType<typeof Config.Redacted>>>>

type UnionToIntersection<U> = (U extends unknown ? (k: U) => void : never) extends (
	k: infer I,
) => void
	? I
	: never

/** Every provider's env map merged; `Partial` below keeps it one object shape. */
type EmailProviderEnv = UnionToIntersection<(typeof providerEnv)[TransportName]>

const isTransport = (name: string): name is TransportName => Object.hasOwn(transports, name)

const isDevTransport = (name: string): name is DevTransportName =>
	Object.hasOwn(devTransports, name)

const slotValue = (name: string, defaultValue: string) =>
	Config.String(name).pipe(Config.withDefault(defaultValue))

/**
 * The deployment half of the email seam. It binds `EMAIL`, the three fixed
 * slots, `EMAIL_FROM`, and every secret the selected transports declare — and
 * rejects a selection the registry does not allow. Provider names appear here
 * and in their transport module, nowhere else.
 */
export const emailEnv = (input: {dev: boolean}) =>
	Effect.gen(function* () {
		const defaults = input.dev ? emailDefaults.dev : emailDefaults.deployed

		const entries = yield* Effect.forEach(TRANSPORT_SLOTS, ({slot, env}) =>
			slotValue(env, defaults[slot] ?? '').pipe(
				Effect.map((value) => [slot, value.trim()] as const),
			),
		)

		// SAFETY: TRANSPORT_SLOTS declares every TransportSlot key, one row per entry.
		const slots = Object.fromEntries(entries) as Record<TransportSlot, string>

		const primary = slots.primary
		const selected = TRANSPORT_SLOTS.map(({slot}) => slots[slot]).filter((name) => name !== '')

		if (primary === '') {
			return yield* Effect.die(new Error('EMAIL_TRANSPORT_PRIMARY is required'))
		}

		for (const {slot} of TRANSPORT_SLOTS) {
			const name = slots[slot]

			if (name === '') continue

			const deployed = isTransport(name)

			if (!deployed && !isDevTransport(name)) {
				return yield* Effect.die(new Error(`unknown email transport: ${name}`))
			}

			if (!input.dev && !deployed) {
				return yield* Effect.die(new Error(`${name} is a local-only email transport`))
			}

			if (slot !== 'primary' && name === 'mailpit') {
				return yield* Effect.die(new Error('mailpit may only be the primary transport'))
			}
		}

		if (new Set(selected).size !== selected.length) {
			return yield* Effect.die(new Error('email transport slots must be distinct'))
		}

		if (primary === 'mailpit' && selected.length > 1) {
			return yield* Effect.die(
				new Error('mailpit is the whole local service; clear the other slots'),
			)
		}

		const from = (yield* Config.String('EMAIL_FROM').pipe(
			Config.withDefault(input.dev ? TEMPLATE_EMAIL_FROM : ''),
		)).trim()

		if (from === '') {
			return yield* Effect.die(new Error('EMAIL_FROM is required'))
		}

		const providerValues: Partial<EmailProviderEnv> = {}

		for (const name of selected) {
			if (!isTransport(name)) continue

			for (const secret of transports[name].secrets) {
				if (!Object.hasOwn(providerEnv[name], secret)) {
					return yield* Effect.die(
						new Error(`${name} declares ${secret} but the email seam does not bind it`),
					)
				}

				// Fails the plan with the variable's name, before deploying.
				yield* Config.Redacted(secret)
			}

			Object.assign(providerValues, providerEnv[name])
		}

		if (!input.dev && from === TEMPLATE_EMAIL_FROM) {
			return yield* Effect.die(new Error('replace the template EMAIL_FROM outside dev'))
		}

		const slotBindings = {
			EMAIL_TRANSPORT_PRIMARY: slots.primary,
			EMAIL_TRANSPORT_SECONDARY: slots.secondary,
			EMAIL_TRANSPORT_TERTIARY: slots.tertiary,
		} satisfies Record<`EMAIL_TRANSPORT_${Uppercase<TransportSlot>}`, string>

		return {
			EMAIL: Cloudflare.Email.SendEmail('EMAIL'),
			...slotBindings,
			EMAIL_FROM: from,
			...providerValues,
		} satisfies EmailEnv
	})

/** Partial so unselected transports bind nothing and the type stays one shape. */
export type EmailEnv = {
	EMAIL: ReturnType<typeof Cloudflare.Email.SendEmail>
	EMAIL_FROM: string
} & Record<`EMAIL_TRANSPORT_${Uppercase<TransportSlot>}`, string> &
	Partial<EmailProviderEnv>

/** The same bindings as the Worker sees them at runtime. */
export type EmailRuntimeEnv = {
	EMAIL: SendEmail
	EMAIL_FROM: string
} & Record<`EMAIL_TRANSPORT_${Uppercase<TransportSlot>}`, string> &
	Partial<Record<keyof EmailProviderEnv, string>>
