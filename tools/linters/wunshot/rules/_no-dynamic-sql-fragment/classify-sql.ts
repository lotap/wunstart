import type {Context, ESTree, Variable} from '@oxlint/plugins'

import {
	assignmentRights,
	hasReassignment,
	importedName,
	memberName,
	patternKeyName,
	resolveVariable,
	staticStringValue,
	unwrapExpression,
} from '../../../shared/estree.ts'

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

/** The drizzle touchpoint a destructured property key selects from `initValue`, if any. */
function classifyDestructuredMember(initValue: SqlValue, key: string | null): SqlValue | null {
	if (key === null) return {kind: 'indirectMethod', method: '[computed]'}

	if (key === 'sql') {
		if (initValue.kind === 'namespace') return {kind: 'sql'}

		if (initValue.kind === 'indirectNamespace') return {kind: 'indirectSql'}
	} else if (isSqlMethod(key)) {
		if (initValue.kind === 'sql') return {kind: 'method', method: key}

		if (
			initValue.kind === 'indirectSql' ||
			initValue.kind === 'indirectNamespace' ||
			initValue.kind === 'dynamicMember' ||
			initValue.kind === 'indirectMethod'
		)
			return {kind: 'indirectMethod', method: key}
	}

	return null
}

/**
 * Walks an object destructuring pattern for `variableName`, threading the
 * member classification through nested property paths such as `{sql: {raw}}`.
 */
function classifyPatternMember(
	context: Context,
	pattern: ESTree.ObjectPattern,
	initValue: SqlValue,
	variableName: string,
): SqlValue | null {
	for (const property of pattern.properties) {
		if (property.type !== 'Property') continue

		const target =
			property.value.type === 'AssignmentPattern' ? property.value.left : property.value

		const key = patternKeyName(context, property.key, property.computed)
		const member = classifyDestructuredMember(initValue, key)

		if (!member) continue

		if (target.type === 'Identifier' && target.name === variableName) return member

		if (target.type === 'ObjectPattern') {
			const nested = classifyPatternMember(context, target, member, variableName)

			if (nested) return nested
		}
	}

	return null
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
export function classifySqlValue(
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

	if (unwrapped.type === 'SequenceExpression') {
		const last = unwrapped.expressions.at(-1)

		return last ? classifySqlValue(context, last, seen) : null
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

		for (const write of assignmentRights(context, variable)) {
			const right = classifySqlValue(context, write.right, nextSeen)

			if (!right) continue

			if (write.kind === 'value') return indirectOf(right)
			const result = classifyDestructuredMember(right, write.key)

			if (result) return indirectOf(result)
		}

		// Direct object destructuring from sql/namespace (`const {raw} = sql`,
		// including nested paths like `{sql: {raw}}`).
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

			const result = classifyPatternMember(context, definition.node.id, initValue, variable.name)

			if (!result) continue

			const directConst =
				definition.node.parent.type === 'VariableDeclaration' &&
				definition.node.parent.kind === 'const' &&
				!hasReassignment(variable)

			return directConst ? result : indirectOf(result)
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
				object.kind === 'dynamicMember' ||
				object.kind === 'indirectSql' ||
				object.kind === 'indirectMethod'
			)
				return {kind: 'indirectMethod', method: '[computed]'}

			// Only a direct or indirect namespace member remains after the kinds above.
			return {kind: 'indirectNamespace'}
		}

		if (property === 'call' || property === 'apply' || property === 'bind') {
			if (object.kind === 'method') return {kind: 'indirectMethod', method: object.method}

			if (object.kind === 'indirectMethod') return object

			if (object.kind === 'dynamicMember') return {kind: 'indirectMethod', method: '[computed]'}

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

		if (object.kind === 'indirectNamespace' && isSqlMethod(property))
			return {kind: 'indirectMethod', method: property}

		if (object.kind === 'dynamicMember' && isSqlMethod(property))
			return {kind: 'indirectMethod', method: property}

		if (object.kind === 'indirectMethod' && isSqlMethod(property))
			return {kind: 'indirectMethod', method: property}

		return null
	}

	return null
}
