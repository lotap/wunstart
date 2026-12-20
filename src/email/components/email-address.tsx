import {Section, Text} from 'react-email'

/**
 * A typed address panel. Security mail carries addresses as text, never links,
 * and breaks mid-token so a long reactivation address stays inside the card.
 */
export function EmailAddress({address}: {address: string}) {
	return (
		<Section className="mb-6 rounded-lg border border-border bg-secondary px-4 py-5">
			<Text className="m-0 font-mono text-sm leading-5 font-semibold break-all text-foreground select-all">
				{address}
			</Text>
		</Section>
	)
}
