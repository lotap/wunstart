import type {Context, ESTree, Variable} from '@oxlint/plugins'

import {isStringLiteral, resolveVariable, unwrapExpression} from '../../../shared/estree.ts'
import {constInitializer, isPathLikeSource} from './estree.ts'

export type GuardName = 'requireAuth' | 'requireAnon' | 'requireAnonRegistered'

const GUARD_SOURCES: Record<GuardName, string> = {
	requireAuth: 'require-auth',
	requireAnon: 'require-anon',
	requireAnonRegistered: 'require-anon-registered',
}

export function guardNameOf(name: string): GuardName | null {
	return name === 'requireAuth' || name === 'requireAnon' || name === 'requireAnonRegistered'
		? name
		: null
}

function projectSrcRoot(context: Context): string {
	const filename = context.filename.replaceAll('\\', '/')

	if (filename.startsWith('src/')) return 'src/'

	const index = filename.lastIndexOf('/src/')

	return index >= 0 ? `${filename.slice(0, index + 1)}src/` : 'src/'
}

/** Resolve a repo import specifier to a path under the project `src/` root; bare packages return null. */
function normalizedImportPath(context: Context, source: string): string | null {
	const filename = context.filename.replaceAll('\\', '/')
	const srcRoot = projectSrcRoot(context)
	let raw: string

	if (source.startsWith('#/') || source.startsWith('@/')) raw = `${srcRoot}${source.slice(2)}`
	else if (source.startsWith('src/')) raw = `${srcRoot}${source.slice(4)}`
	else if (source.startsWith('/')) raw = source
	else if (source === '.' || source === '..' || isPathLikeSource(source)) {
		const directory = filename.slice(0, filename.lastIndexOf('/') + 1)
		raw = `${directory}${source}`
	} else return null

	const parts: string[] = []

	for (const part of raw.split('/')) {
		if (part === '' || part === '.') continue

		if (part === '..') parts.pop()
		else parts.push(part)
	}

	const normalized = `${raw.startsWith('/') ? '/' : ''}${parts.join('/')}`.replace(
		/\.(?:ts|tsx|js|jsx|mjs|cjs|mts|cts)$/u,
		'',
	)

	return normalized.endsWith('/index') ? normalized.slice(0, -'/index'.length) : normalized
}

/** True only for the middleware module defining `guardName` at the project `src/` root. */
export function isRealGuardSource(context: Context, source: string, guardName: GuardName): boolean {
	const normalized = normalizedImportPath(context, source)

	if (normalized === null) return false

	return normalized === `${projectSrcRoot(context)}middleware/${GUARD_SOURCES[guardName]}`
}

/** The string module specifier of a dynamic `import(...)`, or null for a non-literal source. */
function importExpressionSource(expression: ESTree.ImportExpression): string | null {
	const {source} = expression

	return source.type === 'Literal' && isStringLiteral(source) ? source.value : null
}

/**
 * Source specifier of a module namespace binding: a static namespace import,
 * a const alias of one, or a const bound to `await import(...)`. An unawaited
 * `import()` is a Promise, not a namespace, and resolves to null.
 */
export function namespaceImportSource(
	context: Context,
	expression: ESTree.Expression,
	seen: ReadonlySet<Variable> = new Set(),
): string | null {
	const unwrapped = unwrapExpression(expression)

	if (unwrapped.type === 'AwaitExpression') {
		const awaited = unwrapExpression(unwrapped.argument)

		return awaited.type === 'ImportExpression' ? importExpressionSource(awaited) : null
	}

	if (unwrapped.type === 'ImportExpression') return null

	if (unwrapped.type !== 'Identifier') return null
	const variable = resolveVariable(context.sourceCode, unwrapped)

	if (!variable || seen.has(variable)) return null
	const nextSeen = new Set(seen)
	nextSeen.add(variable)

	for (const definition of variable.defs) {
		if (
			definition.type === 'ImportBinding' &&
			definition.parent?.type === 'ImportDeclaration' &&
			definition.node.type === 'ImportNamespaceSpecifier'
		)
			return definition.parent.source.value
	}

	const init = constInitializer(variable)

	return init === null ? null : namespaceImportSource(context, init, nextSeen)
}
