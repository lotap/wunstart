import type {Context, ESTree, Scope, SourceCode, Variable} from '@oxlint/plugins'

/**
 * Resolve an identifier (reference or binding) to the nearest variable,
 * walking lexical scopes outward.
 */
export function resolveVariable(
	sourceCode: SourceCode,
	identifier: ESTree.Node & {name: string},
): Variable | null {
	let scope: Scope | null = sourceCode.getScope(identifier)

	while (scope) {
		const variable = scope.set.get(identifier.name)

		if (variable) return variable
		scope = scope.upper
	}

	return null
}

/** The exported name of an import specifier (`a` in `import {a as b}`). */
export function importedName(specifier: ESTree.ImportSpecifier): string {
	const imported = specifier.imported

	return imported.type === 'Identifier' ? imported.name : imported.value
}

/** True when the node is a string literal (its value equals its own `String()` form). */
export function isStringLiteral(node: ESTree.Argument): node is ESTree.StringLiteral {
	return node.type === 'Literal' && String(node.value) === node.value
}

/** The value of a string literal or an expression-free template literal. */
export function staticStringValue(
	node: ESTree.Expression | ESTree.PrivateIdentifier,
): string | null {
	if (node.type === 'Literal') {
		const {value} = node

		if (String(value) !== value) return null

		return value
	}

	if (node.type === 'TemplateLiteral' && node.expressions.length === 0) {
		const quasi = node.quasis[0]

		return quasi?.value.cooked ?? quasi?.value.raw ?? null
	}

	return null
}

/**
 * The static property name of a member expression. Handles both dot access and
 * computed string/template literals; dynamic computed access returns null.
 */
function staticMemberName(member: ESTree.MemberExpression): string | null {
	if (!member.computed) return member.property.type === 'Identifier' ? member.property.name : null

	return staticStringValue(member.property)
}

/** Unwrap syntax-only expression wrappers (TS casts, non-null `!`, instantiation, optional chains). */
export function unwrapExpression(node: ESTree.Expression): ESTree.Expression {
	let current = node

	while (
		current.type === 'TSAsExpression' ||
		current.type === 'TSSatisfiesExpression' ||
		current.type === 'TSNonNullExpression' ||
		current.type === 'TSTypeAssertion' ||
		current.type === 'TSInstantiationExpression' ||
		current.type === 'ChainExpression'
	)
		current = current.expression

	return current
}

/** True when a binding is written after its initializer (reassignment, compound assignment). */
export function hasReassignment(variable: Variable): boolean {
	return variable.references.some((reference) => reference.isWrite() && !reference.init)
}

/** One value written to a variable after its declaration. */
export type AssignmentWrite =
	| {kind: 'value'; right: ESTree.Expression}
	| {kind: 'property'; right: ESTree.Expression; key: string | null}

/** True when an assignment target pattern directly binds `identifier`. */
function targetContains(node: ESTree.Node | null, identifier: ESTree.Node): boolean {
	if (node === null) return false

	if (node === identifier) return true

	if (node.type === 'AssignmentPattern') return targetContains(node.left, identifier)

	return false
}

/** Locate `identifier` in an object destructuring assignment target. */
function objectPatternTarget(
	context: Context,
	left: ESTree.AssignmentExpression['left'],
	identifier: ESTree.Node,
): {key: string | null} | null {
	if (left.type !== 'ObjectPattern') return null

	for (const property of left.properties) {
		if (property.type === 'RestElement') {
			if (targetContains(property.argument, identifier)) return {key: null}
			continue
		}

		if (
			property.value === identifier ||
			(property.value.type === 'AssignmentPattern' && property.value.left === identifier)
		)
			return {key: patternKeyName(context, property.key, property.computed)}
	}

	return null
}

/**
 * Writes to a variable after its declaration: plain `x = value` assignments and
 * object destructuring assignment targets `({key: x} = value)`. A computed
 * destructuring key that cannot resolve statically reports `key: null`.
 */
export function assignmentRights(context: Context, variable: Variable): AssignmentWrite[] {
	const writes: AssignmentWrite[] = []

	for (const reference of variable.references) {
		if (!reference.isWrite() || reference.init) continue

		const identifier = reference.identifier
		const parent = identifier.parent

		if (parent.type === 'AssignmentExpression' && parent.left === identifier) {
			writes.push({kind: 'value', right: parent.right})
			continue
		}

		let current: ESTree.Node | null = parent

		while (current && current.type !== 'AssignmentExpression') current = current.parent

		if (current?.type !== 'AssignmentExpression') continue

		const target = objectPatternTarget(context, current.left, identifier)

		if (target !== null) writes.push({kind: 'property', right: current.right, key: target.key})
	}

	return writes
}

/**
 * The string bound by a simple `const` (following const aliases), or a string
 * literal. A reassigned or non-const binding resolves to null: its value at a
 * use site cannot be proven from the declaration.
 */
function constStringValue(
	context: Context,
	node: ESTree.Expression,
	seen: ReadonlySet<Variable> = new Set(),
): string | null {
	const unwrapped = unwrapExpression(node)

	if (unwrapped.type !== 'Identifier') return staticStringValue(unwrapped)

	const variable = resolveVariable(context.sourceCode, unwrapped)

	if (!variable || seen.has(variable) || hasReassignment(variable)) return null

	const nextSeen = new Set(seen)
	nextSeen.add(variable)

	for (const definition of variable.defs) {
		if (
			definition.type === 'Variable' &&
			definition.node.type === 'VariableDeclarator' &&
			definition.node.id.type === 'Identifier' &&
			definition.node.parent.type === 'VariableDeclaration' &&
			definition.node.parent.kind === 'const' &&
			definition.node.init !== null
		) {
			const value = constStringValue(context, definition.node.init, nextSeen)

			if (value !== null) return value
		}
	}

	return null
}

/**
 * The property name of a member expression: dot access, a computed string
 * literal, or a computed identifier bound by a simple const string. Dynamic
 * computed access returns null.
 */
export function memberName(context: Context, member: ESTree.MemberExpression): string | null {
	const name = staticMemberName(member)

	if (name !== null || !member.computed) return name

	return constStringValue(context, member.property)
}

/** Static property name of a pattern/object key (`raw`, `{'raw': …}`, numeric, or a const-string computed key). */
export function patternKeyName(
	context: Context,
	key: ESTree.Expression | ESTree.PrivateIdentifier,
	computed: boolean,
): string | null {
	if (!computed) {
		if (key.type === 'Identifier') return key.name

		if (key.type === 'Literal' && (String(key.value) === key.value || Number.isInteger(key.value)))
			return String(key.value)

		return null
	}

	if (key.type === 'PrivateIdentifier') return null

	return constStringValue(context, key) ?? staticStringValue(key)
}
