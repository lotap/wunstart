import type {Context, ESTree, Variable} from '@oxlint/plugins'

import {
	hasReassignment,
	isStringLiteral,
	resolveVariable,
	unwrapExpression,
} from '../../../shared/estree.ts'

/** True for a module-level import binding. */
function isImportedValue(variable: Variable | null): boolean {
	return variable?.defs.some((definition) => definition.type === 'ImportBinding') ?? false
}

/** Initializer of a simple module-level const binding, or null for any other binding. */
function moduleConstInitializer(variable: Variable | null): ESTree.Expression | null {
	if (!variable) return null

	if (variable.scope.type !== 'module' || hasReassignment(variable)) return null

	for (const definition of variable.defs) {
		if (
			definition.type === 'Variable' &&
			definition.node.type === 'VariableDeclarator' &&
			definition.node.id.type === 'Identifier' &&
			definition.node.init !== null &&
			definition.node.parent.type === 'VariableDeclaration' &&
			definition.node.parent.kind === 'const'
		)
			return definition.node.init
	}

	return null
}

/**
 * Static SQL text: literals, templates/concats of statics, module-level const
 * of static text, imports (opaque static values), or TS casts of those.
 */
function isStaticExpression(
	context: Context,
	node: ESTree.Expression,
	seen: ReadonlySet<Variable> = new Set(),
): boolean {
	const unwrapped = unwrapExpression(node)

	if (unwrapped !== node) return isStaticExpression(context, unwrapped, seen)

	if (unwrapped.type === 'Literal' && isStringLiteral(unwrapped)) return true

	if (unwrapped.type === 'Literal') return true

	if (unwrapped.type === 'Identifier') {
		const variable = resolveVariable(context.sourceCode, unwrapped)

		if (!variable) return false

		if (isImportedValue(variable)) return true

		if (seen.has(variable)) return false
		const init = moduleConstInitializer(variable)

		if (init === null) return false
		const nextSeen = new Set(seen)
		nextSeen.add(variable)

		return isStaticExpression(context, init, nextSeen)
	}

	if (unwrapped.type === 'TemplateLiteral')
		return unwrapped.expressions.every((expression) =>
			isStaticExpression(context, expression, seen),
		)

	if (unwrapped.type === 'BinaryExpression' && unwrapped.operator === '+')
		return (
			isStaticExpression(context, unwrapped.left, seen) &&
			isStaticExpression(context, unwrapped.right, seen)
		)

	return false
}

export function isStaticArgument(context: Context, node: ESTree.Argument): boolean {
	if (node.type === 'SpreadElement') return false

	return isStaticExpression(context, node)
}
