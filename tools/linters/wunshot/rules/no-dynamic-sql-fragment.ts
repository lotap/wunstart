import {defineRule} from '@oxlint/plugins'
import type {Context, ESTree, Variable} from '@oxlint/plugins'

import {
	importedName,
	resolveVariable,
	staticMemberName,
	staticStringValue,
} from '../../shared/estree.ts'

const SQL_METHODS = new Set(['raw', 'identifier'])

/** Drizzle's `sql` fragment builders, the two that splice text into SQL */
type SqlMethod = 'raw' | 'identifier'

type SqlExpression =
	| {kind: 'sql'}
	| {kind: 'drizzleNamespace'}
	| {kind: 'method'; method: SqlMethod}
	| {kind: 'dynamicSqlMember'}

function isSqlMethod(name: string): name is SqlMethod {
	return SQL_METHODS.has(name)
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

/** Static property name of a destructuring pattern key (`{raw}` / `{'raw': raw}`). */
function patternKeyName(key: ESTree.Expression | ESTree.PrivateIdentifier, computed: boolean) {
	if (!computed) return key.type === 'Identifier' ? key.name : null

	return staticStringValue(key)
}

function classifiedDefinition(
	context: Context,
	definition: Variable['defs'][number],
	variableName: string,
	seen: ReadonlySet<Variable>,
): SqlExpression | null {
	if (definition.type === 'ImportBinding') {
		if (definition.parent?.type !== 'ImportDeclaration') return null

		if (definition.parent.source.value !== 'drizzle-orm') return null

		if (definition.node.type === 'ImportSpecifier') {
			return importedName(definition.node) === 'sql' ? {kind: 'sql'} : null
		}

		if (definition.node.type === 'ImportNamespaceSpecifier') {
			return {kind: 'drizzleNamespace'}
		}

		return null
	}

	if (definition.type !== 'Variable' || definition.node.type !== 'VariableDeclarator') return null

	const {id, init} = definition.node

	if (!init) return null

	if (id.type === 'Identifier') return classifySqlExpression(context, init, seen)

	if (id.type !== 'ObjectPattern') return null

	const initKind = classifySqlExpression(context, init, seen)

	if (!initKind) return null

	for (const property of id.properties) {
		if (property.type === 'RestElement') {
			if (
				property.argument.type === 'Identifier' &&
				property.argument.name === variableName &&
				initKind.kind === 'sql'
			)
				return {kind: 'sql'}

			continue
		}

		const key = patternKeyName(property.key, property.computed)

		if (key === null) continue

		const value = property.value.type === 'AssignmentPattern' ? property.value.left : property.value

		if (value.type !== 'Identifier' || value.name !== variableName) continue

		if (initKind.kind === 'drizzleNamespace' && key === 'sql') return {kind: 'sql'}

		if (initKind.kind === 'sql' && isSqlMethod(key)) return {kind: 'method', method: key}
	}

	return null
}

/** Classify an expression as drizzle's `sql` object, its module namespace, or a splice method. */
function classifySqlExpression(
	context: Context,
	expression: ESTree.Expression,
	seen: ReadonlySet<Variable> = new Set(),
): SqlExpression | null {
	if (expression.type === 'AwaitExpression') {
		return classifySqlExpression(context, expression.argument, seen)
	}

	if (expression.type === 'ImportExpression') {
		const {source} = expression

		return source.type === 'Literal' && source.value === 'drizzle-orm'
			? {kind: 'drizzleNamespace'}
			: null
	}

	if (expression.type === 'Identifier') {
		const variable = resolveVariable(context.sourceCode, expression)

		if (!variable || seen.has(variable)) return null

		const nextSeen = new Set(seen)
		nextSeen.add(variable)

		for (const definition of variable.defs) {
			const classified = classifiedDefinition(context, definition, variable.name, nextSeen)

			if (classified) return classified
		}

		return null
	}

	if (expression.type === 'MemberExpression') {
		const property = staticMemberName(expression)
		const object = classifySqlExpression(context, expression.object, seen)

		if (!object) return null

		if (property === null) {
			return object.kind === 'sql' ? {kind: 'dynamicSqlMember'} : null
		}

		if (object.kind === 'drizzleNamespace' && property === 'sql') return {kind: 'sql'}

		if (object.kind === 'sql' && isSqlMethod(property)) return {kind: 'method', method: property}

		return null
	}

	return null
}

/** A string literal is the only literal whose value equals its own `String()` form */
const isStringLiteral = (node: ESTree.Argument): node is ESTree.StringLiteral =>
	node.type === 'Literal' && String(node.value) === node.value

/**
 * Ban `sql.raw` / `sql.identifier` with a dynamic argument, including computed
 * access and local aliases of `sql` or its methods.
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

			if (node.type === 'Identifier')
				return isModuleLevelValue(resolveVariable(context.sourceCode, node))

			if (node.type === 'TemplateLiteral') {
				return node.expressions.every(
					(expression) =>
						expression.type === 'Identifier' &&
						isModuleLevelValue(resolveVariable(context.sourceCode, expression)),
				)
			}

			return false
		}

		return {
			CallExpression(node) {
				const callee = classifySqlExpression(context, node.callee)

				if (!callee) return

				if (callee.kind !== 'method' && callee.kind !== 'dynamicSqlMember') return

				const method = callee.kind === 'method' ? callee.method : '[computed]'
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
