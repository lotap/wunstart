import type {Context, ESTree, Variable} from '@oxlint/plugins'

import {
	hasReassignment,
	importedName,
	memberName,
	patternKeyName,
	resolveVariable,
	unwrapExpression,
} from '../../../shared/estree.ts'
import {constInitializer} from './estree.ts'
import {guardNameOf, isRealGuardSource, namespaceImportSource, type GuardName} from './source.ts'

function guardImportName(context: Context, variable: Variable): GuardName | null {
	for (const definition of variable.defs) {
		if (
			definition.type !== 'ImportBinding' ||
			definition.parent?.type !== 'ImportDeclaration' ||
			definition.node.type !== 'ImportSpecifier'
		)
			continue
		const name = guardNameOf(importedName(definition.node))

		if (name !== null && isRealGuardSource(context, definition.parent.source.value, name))
			return name
	}

	return null
}

/** True for a never-reassigned `const` declarator (simple or destructured). */
function isConstDeclarator(variable: Variable): boolean {
	if (hasReassignment(variable)) return false

	return variable.defs.some(
		(definition) =>
			definition.type === 'Variable' &&
			definition.node.type === 'VariableDeclarator' &&
			definition.node.parent.type === 'VariableDeclaration' &&
			definition.node.parent.kind === 'const',
	)
}

/** True for `{guard}` destructured from a real guard-module namespace. */
function isDestructuredGuard(context: Context, variable: Variable): boolean {
	if (!isConstDeclarator(variable)) return false

	for (const definition of variable.defs) {
		if (definition.type !== 'Variable' || definition.node.type !== 'VariableDeclarator') continue
		const {id, init} = definition.node

		if (id.type !== 'ObjectPattern' || init === null) continue
		const sourceValue = namespaceImportSource(context, init)

		if (sourceValue === null) continue

		for (const property of id.properties) {
			if (property.type !== 'Property') continue

			const value =
				property.value.type === 'AssignmentPattern' ? property.value.left : property.value

			if (value.type !== 'Identifier' || value.name !== variable.name) continue
			const name = guardNameOf(patternKeyName(context, property.key, property.computed) ?? '')

			if (name !== null && isRealGuardSource(context, sourceValue, name)) return true
		}
	}

	return false
}

/**
 * True for a real guard import, namespace member, destructured namespace guard,
 * or a simple const alias of any of those.
 */
export function isGuardExpression(
	context: Context,
	expression: ESTree.Expression,
	seen: ReadonlySet<Variable> = new Set(),
): boolean {
	const unwrapped = unwrapExpression(expression)

	if (unwrapped.type === 'AwaitExpression')
		return isGuardExpression(context, unwrapped.argument, seen)

	if (unwrapped.type === 'Identifier') {
		const variable = resolveVariable(context.sourceCode, unwrapped)

		if (!variable || seen.has(variable) || hasReassignment(variable)) return false

		if (guardImportName(context, variable) !== null) return true
		const nextSeen = new Set(seen)
		nextSeen.add(variable)
		const init = constInitializer(variable)

		if (init !== null && isGuardExpression(context, init, nextSeen)) return true

		return isDestructuredGuard(context, variable)
	}

	if (unwrapped.type !== 'MemberExpression') return false
	const name = guardNameOf(memberName(context, unwrapped) ?? '')

	if (name === null) return false
	const source = namespaceImportSource(context, unwrapped.object)

	return source !== null && isRealGuardSource(context, source, name)
}
