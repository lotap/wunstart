import {defineRule} from '@oxlint/plugins'
import type {Context, ESTree, Scope, Variable} from '@oxlint/plugins'

const SQL_METHODS = new Set(['raw', 'identifier'])

/** Drizzle's `sql` fragment builders, the two that splice text into SQL */
type SqlMethod = 'raw' | 'identifier'

function isSqlMethod(name: string): name is SqlMethod {
	return SQL_METHODS.has(name)
}

/** Resolve an identifier to the nearest binding, walking lexical scopes outward */
function resolveVariable(context: Context, node: ESTree.IdentifierReference) {
	let scope: Scope | null = context.sourceCode.getScope(node)

	while (scope) {
		const variable = scope.set.get(node.name)

		if (variable) return variable
		scope = scope.upper
	}

	return null
}

/**
 * True when the variable is a module-level binding whose value cannot be a
 * request value: an import binding, or a top-level `const`.
 *
 * `variable.scope` is the declaring scope, so a function parameter or a local
 * `const` that shadows a module-level name resolves to that nearer variable and
 * fails here.
 */
function isModuleLevelValue(variable: Variable | null) {
	const [definition] = variable?.defs ?? []

	if (!definition) return false

	if (definition.type === 'ImportBinding') return true

	return (
		definition.type === 'Variable' &&
		definition.parent?.type === 'VariableDeclaration' &&
		definition.parent.kind === 'const' &&
		variable?.scope.type === 'module'
	)
}

/** True for the `sql` export from drizzle-orm, however it is imported */
function isSqlBinding(variable: Variable | null) {
	const [definition] = variable?.defs ?? []

	if (!definition) return false

	if (definition.type === 'ImportBinding') {
		if (definition.parent?.type !== 'ImportDeclaration') return false

		if (definition.parent.source.value !== 'drizzle-orm') return false

		if (definition.node.type === 'ImportSpecifier') {
			const imported = definition.node.imported

			return (imported.type === 'Identifier' ? imported.name : imported.value) === 'sql'
		}

		return false
	}

	if (definition.type === 'Variable' && definition.node.type === 'VariableDeclarator') {
		const init = definition.node.init
		const awaited = init?.type === 'AwaitExpression' ? init.argument : init

		return (
			awaited?.type === 'ImportExpression' &&
			awaited.source.type === 'Literal' &&
			awaited.source.value === 'drizzle-orm'
		)
	}

	return false
}

/** True for a namespace binding of the whole drizzle-orm module */
function isDrizzleNamespace(variable: Variable | null) {
	const [definition] = variable?.defs ?? []

	if (!definition) return false

	if (definition.type === 'ImportBinding') {
		return (
			definition.node.type === 'ImportNamespaceSpecifier' &&
			definition.parent?.type === 'ImportDeclaration' &&
			definition.parent.source.value === 'drizzle-orm'
		)
	}

	if (definition.type === 'Variable' && definition.node.type === 'VariableDeclarator') {
		const init = definition.node.init
		const awaited = init?.type === 'AwaitExpression' ? init.argument : init

		return (
			awaited?.type === 'ImportExpression' &&
			awaited.source.type === 'Literal' &&
			awaited.source.value === 'drizzle-orm'
		)
	}

	return false
}

function identifierName(node: ESTree.MemberExpression['property']): string | null {
	return node.type === 'Identifier' ? node.name : null
}

/** A string literal is the only literal whose value equals its own `String()` form */
const isStringLiteral = (node: ESTree.Argument): node is ESTree.StringLiteral =>
	node.type === 'Literal' && String(node.value) === node.value

/**
 * Ban `sql.raw` / `sql.identifier` with a dynamic argument.
 *
 * The two builders splice their argument into the statement text, so a request
 * value reaching them is SQL injection. A string literal or a module-level
 * `const`/import is static by construction; a call, member access, parameter,
 * or local/shadowed variable is not.
 */
export const noDynamicSqlFragmentRule = defineRule({
	meta: {
		type: 'problem',
		docs: {
			description:
				'Disallow dynamic arguments to drizzle `sql.raw` / `sql.identifier`; use a string literal or a module-level const.',
		},
		messages: {
			dynamicSqlFragment:
				'`sql.{{method}}` splices its argument into SQL. Pass a string literal or a module-level const, or bind the value with `sql.placeholder`.',
		},
	},
	create(context) {
		const isStaticArgument = (node: ESTree.Argument): boolean => {
			if (node.type === 'SpreadElement') return false

			if (isStringLiteral(node)) return true

			if (node.type === 'Identifier') return isModuleLevelValue(resolveVariable(context, node))

			if (node.type === 'TemplateLiteral') {
				return node.expressions.every(
					(expression) =>
						expression.type === 'Identifier' &&
						isModuleLevelValue(resolveVariable(context, expression)),
				)
			}

			return false
		}

		return {
			CallExpression(node) {
				if (node.callee.type !== 'MemberExpression' || node.callee.computed) return

				const method = identifierName(node.callee.property)

				if (!method || !isSqlMethod(method)) return

				const owner = node.callee.object

				const sqlOwner =
					owner.type === 'Identifier'
						? isSqlBinding(resolveVariable(context, owner))
						: owner.type === 'MemberExpression' &&
							!owner.computed &&
							identifierName(owner.property) === 'sql' &&
							owner.object.type === 'Identifier' &&
							isDrizzleNamespace(resolveVariable(context, owner.object))

				if (!sqlOwner) return

				const [argument] = node.arguments

				if (argument && isStaticArgument(argument)) return

				context.report({
					node,
					messageId: 'dynamicSqlFragment',
					data: {method},
				})
			},
		}
	},
})
