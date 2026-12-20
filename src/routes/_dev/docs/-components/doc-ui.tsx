import {mergeProps} from '@base-ui/react/merge-props'
import {useRender} from '@base-ui/react/use-render'
import {cva} from 'class-variance-authority'
import {cn} from 'cn'
import {Info, TriangleAlert} from 'lucide-react'

/** Small uppercase label used above code, tables, and sidebar groups. */
export function MicroLabel({className, children, ...props}: React.ComponentProps<'p'>) {
	return (
		<p
			className={cn('font-mono text-xs tracking-widest text-muted-foreground uppercase', className)}
			{...props}
		>
			{children}
		</p>
	)
}

/** Table header with the same treatment as a {@link MicroLabel}. */
export function PanelTableHeader({className, children, ...props}: React.ComponentProps<'th'>) {
	return (
		<th
			className={cn('font-mono text-xs tracking-widest text-muted-foreground uppercase', className)}
			{...props}
		>
			{children}
		</th>
	)
}

/** Inline link for docs copy. Pass `render` for a router link. */
export function DocLink({className, render, ...props}: useRender.ComponentProps<'a'>) {
	return useRender({
		defaultTagName: 'a',
		props: mergeProps<'a'>(
			{
				className: cn(
					'text-foreground underline decoration-muted-foreground/50 underline-offset-4 transition-colors hover:decoration-foreground focus-visible:rounded-sm focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none',
					className,
				),
			},
			props,
		),
		render,
	})
}

/** Button that looks like a {@link DocLink}. */
export function DocLinkButton({className, children, ...props}: React.ComponentProps<'button'>) {
	return (
		<button
			type="button"
			className={cn(
				'text-foreground underline decoration-muted-foreground/50 underline-offset-4 transition-colors hover:decoration-foreground focus-visible:rounded-sm focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none',
				'inline cursor-pointer',
				className,
			)}
			{...props}
		>
			{children}
		</button>
	)
}

/** Bulleted prose list used in docs panels. */
export function DocBulletList({
	children,
	className,
}: {
	children: React.ReactNode
	className?: string
}) {
	return (
		<ul
			className={cn(
				'flex list-disc flex-col gap-2 pl-5 text-base leading-relaxed text-muted-foreground marker:text-muted-foreground/50',
				className,
			)}
		>
			{children}
		</ul>
	)
}

/** Inline code in a monospace box. */
export function InlineCode({children}: {children: React.ReactNode}) {
	return (
		<code className="rounded-sm bg-muted px-1 py-0.5 font-mono text-sm text-foreground">
			{children}
		</code>
	)
}

/** Heading for the content of a side panel. */
export function PanelHeader({title, description}: {title: string; description: string}) {
	return (
		<header className="flex flex-col gap-3">
			<h4 className="font-heading text-4xl leading-tight">{title}</h4>
			<p className="max-w-2xl text-lg leading-relaxed text-muted-foreground">{description}</p>
		</header>
	)
}

/** Paragraph style for docs sections. */
export function Prose({children}: {children: React.ReactNode}) {
	return <p className="max-w-3xl text-base leading-relaxed text-muted-foreground">{children}</p>
}

const docNoteVariants = cva(
	'max-w-3xl rounded-lg border bg-card p-4 text-sm leading-relaxed text-muted-foreground',
	{
		variants: {
			variant: {
				info: '',
				warning: 'border-destructive/25',
			},
		},
		defaultVariants: {variant: 'info'},
	},
)

const docNoteIcons = {info: Info, warning: TriangleAlert} as const

type DocNoteVariant = keyof typeof docNoteIcons

/** Icon-led callout for a caveat or exception inside a docs section. */
export function DocNote({
	variant = 'info',
	title,
	children,
}: {
	variant?: DocNoteVariant
	title: string
	children: React.ReactNode
}) {
	const Icon = docNoteIcons[variant]

	return (
		<aside
			data-variant={variant}
			aria-label={title}
			className={cn('group', docNoteVariants({variant}))}
		>
			<div className="flex items-start gap-3">
				<Icon
					className="mt-0.5 size-4 shrink-0 group-data-[variant=warning]:text-destructive"
					aria-hidden="true"
				/>
				<div className="flex flex-col gap-1">
					<p className="font-medium text-foreground group-data-[variant=warning]:text-destructive">
						{title}
					</p>
					<div>{children}</div>
				</div>
			</div>
		</aside>
	)
}

/** Titled block inside a side panel. Callers compose the content as children. */
export function PanelSection({
	id,
	title,
	className,
	children,
}: {
	id: string
	title: string
	className?: string
	children?: React.ReactNode
}) {
	return (
		<section aria-labelledby={id} className={cn('mt-12', className)}>
			<h5 id={id} className="scroll-mt-(--header-dock,0px) font-heading text-3xl font-medium">
				{title}
			</h5>
			{children && <div className="mt-4 flex flex-col gap-4">{children}</div>}
		</section>
	)
}

/** Subheading inside a panel section; groups blocks under one task. */
export function PanelSubheading({children}: {children: React.ReactNode}) {
	return <h6 className="mt-4 font-heading text-2xl font-medium">{children}</h6>
}

/** Ordered actions inside a panel subsection. */
export function StepList({
	steps,
}: {
	steps: ReadonlyArray<{readonly id: string; readonly content: React.ReactNode}>
}) {
	return (
		<ol className="flex flex-col gap-3">
			{steps.map((step, index) => (
				<li key={step.id} className="flex items-start gap-3">
					<span
						aria-hidden="true"
						className="w-5 shrink-0 font-mono text-xs leading-6.5 text-muted-foreground"
					>
						{String(index + 1).padStart(2, '0')}
					</span>
					<div className="min-w-0 flex-1 text-base leading-relaxed text-muted-foreground">
						{step.content}
					</div>
				</li>
			))}
		</ol>
	)
}

/** Bordered list used for reference rows. */
export function PanelList({children, className}: {children: React.ReactNode; className?: string}) {
	return <ul className={cn('overflow-hidden rounded-xl border', className)}>{children}</ul>
}

const rowWidths = {
	narrow: 'sm:grid-cols-[13rem_1fr]',
	medium: 'sm:grid-cols-[15rem_1fr]',
	wide: 'sm:grid-cols-[19rem_1fr]',
} as const

const labelSizes = {xs: 'text-xs', sm: 'text-sm'} as const

function PanelRowLabel({
	variant,
	size,
	children,
}: {
	variant: 'code' | 'text' | 'plain'
	size: 'sm' | 'xs'
	children: React.ReactNode
}) {
	if (variant === 'code') {
		return <code className={cn('font-mono text-foreground', labelSizes[size])}>{children}</code>
	}

	if (variant === 'text') return <p className="text-sm font-medium">{children}</p>

	return children
}

/** One label/description row in a {@link PanelList}. */
export function PanelRow({
	label,
	children,
	width = 'narrow',
	labelVariant = 'code',
	labelSize = 'sm',
}: {
	label: React.ReactNode
	children: React.ReactNode
	width?: keyof typeof rowWidths
	labelVariant?: 'code' | 'text' | 'plain'
	labelSize?: 'sm' | 'xs'
}) {
	return (
		<li className={cn('grid gap-1 border-t px-5 py-4 first:border-t-0 sm:gap-4', rowWidths[width])}>
			<PanelRowLabel variant={labelVariant} size={labelSize}>
				{label}
			</PanelRowLabel>
			<p className="text-base leading-relaxed text-muted-foreground">{children}</p>
		</li>
	)
}
