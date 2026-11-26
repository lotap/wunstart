/**
 * The email provider registry. Runtime selection (`src/email/layer.ts`) and
 * deployment bindings (`src/infra/email.ts`) both read this, so the transport
 * list, slots, and defaults are declared once.
 */

/** Transports in the sender chain; each provides `send(message)`. */
export const transports = {
	sendemail: {secrets: []},
	brevo: {secrets: ['BREVO_API_KEY']},
} as const satisfies Record<string, {secrets: readonly string[]}>

/**
 * Dev-only transports. Mailpit is the whole service locally, not a fallback
 * hop, so it stays out of the sender chain and out of the binding map.
 */
export const devTransports = {mailpit: {}} as const

export type TransportName = keyof typeof transports

export type DevTransportName = keyof typeof devTransports

export const isTransport = (name: string): name is TransportName => Object.hasOwn(transports, name)

const isDevTransport = (name: string): name is DevTransportName =>
	Object.hasOwn(devTransports, name)

export type SelectedTransport = TransportName | DevTransportName

export type TransportSelection =
	| {readonly ok: true; readonly names: readonly SelectedTransport[]}
	| {readonly ok: false; readonly message: string}

/**
 * Validate the ordered slot values. Deploy-time bindings and the runtime layer
 * call this, so a new slot rule lands in one place.
 */
export function validateTransportSelection(
	values: readonly string[],
	dev: boolean,
): TransportSelection {
	if ((values[0] ?? '') === '') {
		return {ok: false, message: 'EMAIL_TRANSPORT_PRIMARY is required'}
	}

	const names: Array<SelectedTransport> = []

	for (const [index, value] of values.entries()) {
		if (value === '') continue

		if (isTransport(value)) {
			names.push(value)
			continue
		}

		if (isDevTransport(value)) {
			if (!dev) return {ok: false, message: `${value} is a local-only email transport`}

			if (index !== 0) {
				return {ok: false, message: `${value} may only be the primary transport`}
			}

			names.push(value)
			continue
		}

		return {ok: false, message: `unknown email transport: ${value}`}
	}

	if (new Set(names).size !== names.length) {
		return {ok: false, message: 'email transport slots must be distinct'}
	}

	if (names[0] === 'mailpit' && names.length > 1) {
		return {ok: false, message: 'mailpit is the whole local service; clear the other slots'}
	}

	return {ok: true, names}
}

/**
 * Fixed selection slots. Workers env is static, so this is a constant, not a
 * discovery mechanism: a fourth slot is one entry here plus one binding in
 * `src/infra/email.ts`. An unbounded provider list would need a single ordered
 * chain variable instead.
 */
export const TRANSPORT_SLOTS = [
	{slot: 'primary', env: 'EMAIL_TRANSPORT_PRIMARY'},
	{slot: 'secondary', env: 'EMAIL_TRANSPORT_SECONDARY'},
	{slot: 'tertiary', env: 'EMAIL_TRANSPORT_TERTIARY'},
] as const

export type TransportSlot = (typeof TRANSPORT_SLOTS)[number]['slot']

/**
 * Template sender used in development; deployed stages must replace it.
 */
export const TEMPLATE_EMAIL_FROM = 'noreply@wunstart.com'

export const emailDefaults: Record<
	'dev' | 'deployed',
	Partial<Record<TransportSlot, DevTransportName | TransportName>>
> = {
	dev: {primary: 'mailpit'},
	deployed: {primary: 'sendemail'},
}
