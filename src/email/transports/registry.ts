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

// SAFETY: Object.keys of a non-empty literal object returns exactly its keys.
export const transportNames = Object.keys(transports) as [TransportName, ...TransportName[]]

// SAFETY: same, for the dev-only group.
export const devTransportNames = Object.keys(devTransports) as [
	DevTransportName,
	...DevTransportName[],
]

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

export const emailDefaults: Record<
	'dev' | 'deployed',
	Partial<Record<TransportSlot, DevTransportName | TransportName>>
> = {
	dev: {primary: 'mailpit'},
	deployed: {primary: 'sendemail'},
}
