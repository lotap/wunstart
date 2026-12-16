import type {Context, ESTree, Variable} from '@oxlint/plugins'

import {
	hasReassignment,
	importedName,
	memberName,
	resolveVariable,
	unwrapExpression,
} from '../../../shared/estree.ts'
import {constInitializer, isPathLikeSource} from './estree.ts'
import {namespaceImportSource} from './source.ts'

/** `@tanstack/react-start` (including subpaths) or a repo wrapper; unrelated bare packages are not. */
function isRealFactorySource(source: string): boolean {
	return (
		source === '@tanstack/react-start' ||
		source.startsWith('@tanstack/react-start/') ||
		isPathLikeSource(source)
	)
}

/**
 * True for `createServerFn` imports/aliases/namespace members; unrelated bare
 * packages and non-const aliases are rejected.
 */
export function isCreateServerFnFactory(
	context: Context,
	expression: ESTree.Expression,
	seen: ReadonlySet<Variable> = new Set(),
): boolean {
	const unwrapped = unwrapExpression(expression)

	if (unwrapped.type === 'MemberExpression') {
		const source = namespaceImportSource(context, unwrapped.object)

		return (
			memberName(context, unwrapped) === 'createServerFn' &&
			source !== null &&
			isRealFactorySource(source)
		)
	}

	if (unwrapped.type !== 'Identifier') return false
	const variable = resolveVariable(context.sourceCode, unwrapped)

	if (!variable) return unwrapped.name === 'createServerFn'

	if (seen.has(variable) || hasReassignment(variable)) return false

	for (const definition of variable.defs) {
		if (
			definition.type === 'ImportBinding' &&
			definition.parent?.type === 'ImportDeclaration' &&
			definition.node.type === 'ImportSpecifier' &&
			importedName(definition.node) === 'createServerFn' &&
			isRealFactorySource(definition.parent.source.value)
		)
			return true
	}

	const init = constInitializer(variable)

	if (init === null) return false
	const nextSeen = new Set(seen)
	nextSeen.add(variable)

	return isCreateServerFnFactory(context, init, nextSeen)
}

/** True for an import from a bare package other than the real factory package. */
export function isBarePackageVariable(variable: Variable): boolean {
	return variable.defs.some(
		(definition) =>
			definition.type === 'ImportBinding' &&
			definition.parent?.type === 'ImportDeclaration' &&
			!isPathLikeSource(definition.parent.source.value) &&
			!isRealFactorySource(definition.parent.source.value),
	)
}
