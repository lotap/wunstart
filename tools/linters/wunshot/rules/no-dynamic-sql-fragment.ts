import {defineRule} from '@oxlint/plugins'
import type {Context, ESTree, Variable} from '@oxlint/plugins'

import {
	assignmentRights,
	hasReassignment,
	importedName,
	isStringLiteral,
	memberName,
	patternKeyName,
	resolveVariable,
	staticStringValue,
	unwrapExpression,
} from '../../shared/estree.ts'

/** The two drizzle builders that splice text into SQL. */
const SQL_METHODS = new Set(['raw', 'identifier'])

type SqlMethod = 'raw' | 'identifier'

type SqlComputedMethod = SqlMethod | '[computed]'

type SqlValue =
	| {kind: 'sql'}
	| {kind: 'namespace'}
	| {kind: 'method'; method: SqlMethod}
	| {kind: 'dynamicMember'}
	| {kind: 'indirectSql'}
	| {kind: 'indirectNamespace'}
	| {kind: 'indirectMethod'; method: SqlComputedMethod}

function isSqlMethod(name: string): name is SqlMethod {
	return SQL_METHODS.has(name)
}

function indirectOf(value: SqlValue): SqlValue {
	switch (value.kind) {
		case 'sql':
			return {kind: 'indirectSql'}
		case 'namespace':
			return {kind: 'indirectNamespace'}
		case 'method':
			return {kind: 'indirectMethod', method: value.method}
		case 'dynamicMember':
			return {kind: 'indirectMethod', method: '[computed]'}
		default:
			return value
	}
}

/** True for a module-level import or top-level const binding. */
function isModuleLevelValue(variable: Variable | null): boolean {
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

/** `sql` for drizzle's named import binding, `namespace` for its namespace import. */
function directImportKind(variable: Variable | null): 'sql' | 'namespace' | null {
	for (const definition of variable?.defs ?? []) {
		if (
			definition.type !== 'ImportBinding' ||
			definition.parent?.type !== 'ImportDeclaration' ||
			definition.parent.source.value !== 'drizzle-orm'
		)
			continue

		if (definition.node.type === 'ImportSpecifier' && importedName(definition.node) === 'sql')
			return 'sql'

		if (definition.node.type === 'ImportNamespaceSpecifier') return 'namespace'
	}

	return null
}

/** Classify direct drizzle `sql` access: imports, const aliases/destructuring, TS casts, computed members. */
function classifySqlValue(
	context: Context,
	expression: ESTree.Expression,
	seen: ReadonlySet<Variable> = new Set(),
): SqlValue | null {
	const unwrapped = unwrapExpression(expression)

	if (unwrapped.type === 'AwaitExpression')
		return classifySqlValue(context, unwrapped.argument, seen)

	if (unwrapped.type === 'ImportExpression') {
		return staticStringValue(unwrapped.source) === 'drizzle-orm' ? {kind: 'namespace'} : null
	}

	if (unwrapped.type === 'Identifier') {
		const variable = resolveVariable(context.sourceCode, unwrapped)

		if (!variable) return null
		const direct = directImportKind(variable)

		if (direct === 'sql') return {kind: 'sql'}

		if (direct === 'namespace') return {kind: 'namespace'}

		if (seen.has(variable)) return null
		const nextSeen = new Set(seen)
		nextSeen.add(variable)

		// Non-const/reassigned bindings are indirect: a mutable binding is not a
		// const alias, even when its initializer is direct sql.
		for (const definition of variable.defs) {
			if (
				definition.type !== 'Variable' ||
				definition.node.type !== 'VariableDeclarator' ||
				definition.node.id.type !== 'Identifier' ||
				definition.node.init === null
			)
				continue

			const value = classifySqlValue(context, definition.node.init, nextSeen)

			if (!value) continue

			const directConst =
				definition.node.parent.type === 'VariableDeclaration' &&
				definition.node.parent.kind === 'const' &&
				!hasReassignment(variable)

			return directConst ? value : indirectOf(value)
		}

		for (const right of assignmentRights(variable)) {
			const value = classifySqlValue(context, right, nextSeen)

			if (value) return indirectOf(value)
		}

		// Direct object destructuring from sql/namespace (`const {raw} = sql`).
		for (const definition of variable.defs) {
			if (
				definition.type !== 'Variable' ||
				definition.node.type !== 'VariableDeclarator' ||
				definition.node.id.type !== 'ObjectPattern' ||
				definition.node.init === null
			)
				continue

			const initValue = classifySqlValue(context, definition.node.init, nextSeen)

			if (!initValue) continue

			for (const property of definition.node.id.properties) {
				if (property.type !== 'Property') continue

				const binding =
					property.value.type === 'AssignmentPattern' ? property.value.left : property.value

				if (binding.type !== 'Identifier' || binding.name !== variable.name) continue
				const key = patternKeyName(context, property.key, property.computed)

				if (key === null) continue

				let result: SqlValue | null = null

				if (key === 'sql') {
					if (initValue.kind === 'namespace') result = {kind: 'sql'}
					else if (initValue.kind === 'indirectNamespace') result = {kind: 'indirectSql'}
				} else if (isSqlMethod(key)) {
					if (initValue.kind === 'sql') result = {kind: 'method', method: key}
					else if (initValue.kind === 'indirectSql') result = {kind: 'indirectMethod', method: key}
				}

				if (!result) continue

				const directConst =
					definition.node.parent.type === 'VariableDeclaration' &&
					definition.node.parent.kind === 'const' &&
					!hasReassignment(variable)

				return directConst ? result : indirectOf(result)
			}
		}

		return null
	}

	if (unwrapped.type === 'MemberExpression') {
		const property = memberName(context, unwrapped)
		const object = classifySqlValue(context, unwrapped.object, seen)

		if (!object) return null

		if (property === null) {
			if (object.kind === 'sql') return {kind: 'dynamicMember'}

			if (
				object.kind === 'method' ||
				object.kind === 'indirectSql' ||
				object.kind === 'indirectMethod'
			)
				return {kind: 'indirectMethod', method: '[computed]'}

			return null
		}

		if (property === 'call' || property === 'apply' || property === 'bind') {
			if (object.kind === 'method') return {kind: 'indirectMethod', method: object.method}

			if (object.kind === 'indirectMethod') return object

			return null
		}

		if (object.kind === 'namespace' && property === 'sql') return {kind: 'sql'}

		if (
			(object.kind === 'indirectNamespace' || object.kind === 'indirectSql') &&
			property === 'sql'
		)
			return {kind: 'indirectSql'}

		if (object.kind === 'sql' && isSqlMethod(property)) return {kind: 'method', method: property}

		if (object.kind === 'indirectSql' && isSqlMethod(property))
			return {kind: 'indirectMethod', method: property}

		if (object.kind === 'indirectMethod' && isSqlMethod(property))
			return {kind: 'indirectMethod', method: property}

		return null
	}

	return null
}

/** Static SQL text: literals, templates/concats of statics, module-level const/import, or TS casts of those. */
function isStaticExpression(context: Context, node: ESTree.Expression): boolean {
	const unwrapped = unwrapExpression(node)

	if (unwrapped !== node) return isStaticExpression(context, unwrapped)

	if (unwrapped.type === 'Literal' && isStringLiteral(unwrapped)) return true

	if (unwrapped.type === 'Literal') return true

	if (unwrapped.type === 'Identifier')
		return isModuleLevelValue(resolveVariable(context.sourceCode, unwrapped))

	if (unwrapped.type === 'TemplateLiteral')
		return unwrapped.expressions.every((expression) => isStaticExpression(context, expression))

	if (unwrapped.type === 'BinaryExpression' && unwrapped.operator === '+')
		return (
			isStaticExpression(context, unwrapped.left) && isStaticExpression(context, unwrapped.right)
		)

	return false
}

function isStaticArgument(context: Context, node: ESTree.Argument): boolean {
	if (node.type === 'SpreadElement') return false

	return isStaticExpression(context, node)
}

/**
 * Ban dynamic arguments to drizzle `sql.raw` / `sql.identifier`, including
 * direct computed access and const aliases/direct destructuring of `sql`.
 *
 * Scope: a syntactic backstop for direct calls through the `drizzle-orm`
 * import, literal `import('drizzle-orm')`, const aliases/direct object
 * destructuring, and syntax-only TS casts/optional chains. Non-const or
 * reassigned bindings and assignment writes are indirect routing: a mutable
 * binding is not a const alias. `.call`/`.apply`/`.bind` and computed access
 * on a method (`sql.raw[key]`) are rejected as indirect method calls.
 *
 * Out of scope (review-enforced; keep `sql` imports direct): wrapper modules
 * and re-exports, `require`/nonliteral module loading, parameters, holders,
 * conditionals, function returns, array destructuring, and `.bind`-fed/spread
 * aliases beyond the const surface.
 * Unrelated `raw`/`identifier` functions and unresolvable receivers stay
 * unflagged. Static arguments are literals, templates/concatenations over
 * static text, module-level const/import identifiers, or TS casts of those;
 * member expressions and local variables are not static.
 */
export const noDynamicSqlFragmentRule = defineRule({
	meta: {
		type: 'problem',
		docs: {
			description:
				'Disallow dynamic arguments to drizzle `sql.raw` / `sql.identifier` and non-const or indirect routing of `sql`; use the direct import with static text.',
		},
		messages: {
			dynamicSqlFragment:
				'`sql.{{method}}` splices its argument into SQL. Pass a string literal, static template/concatenation, or module-level const/import, or bind the value with `sql.placeholder`.',
			indirectSqlFragment:
				'`sql.{{method}}` must be called directly on the const `drizzle-orm` `sql` import (const aliases and direct destructuring allowed). A non-const/reassigned binding, assignment write, `.call`/`.apply`/`.bind`, or computed access on a method routes `sql` indirectly; call the method directly with a static argument.',
		},
	},
	create(context) {
		return {
			CallExpression(node) {
				const callee = classifySqlValue(context, node.callee)

				if (!callee) return

				if (callee.kind === 'indirectMethod') {
					context.report({
						node,
						messageId: 'indirectSqlFragment',
						data: {method: callee.method},
					})

					return
				}

				if (callee.kind !== 'method' && callee.kind !== 'dynamicMember') return
				const method = callee.kind === 'dynamicMember' ? '[computed]' : callee.method
				const [argument] = node.arguments

				if (argument !== undefined && isStaticArgument(context, argument)) return

				context.report({
					node,
					messageId: 'dynamicSqlFragment',
					data: {method},
				})
			},
		}
	},
})
