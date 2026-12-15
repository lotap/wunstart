import type {Context, ESTree, Scope, SourceCode, Variable} from '@oxlint/plugins'

export type FunctionNode = ESTree.Function | ESTree.ArrowFunctionExpression

/** True for function declarations, function expressions, and arrow functions. */
function isFunctionNode(node: ESTree.Node): node is FunctionNode {
	return (
		node.type === 'FunctionDeclaration' ||
		node.type === 'FunctionExpression' ||
		node.type === 'ArrowFunctionExpression'
	)
}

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

/** Every value an AST node slot can hold: a node, nodes, or a scalar slot. */
type AstSlotValue =
	| ESTree.Node
	| ESTree.Node[]
	| string
	| number
	| bigint
	| boolean
	| RegExp
	| null
	| undefined

/** True when a traversed child value is an AST node (an object carrying a string `type`). */
function isNode(value: unknown): value is ESTree.Node {
	if (value === null || Array.isArray(value) || !(value instanceof Object)) return false

	// SAFETY: `instanceof Object` narrows to a record here; only the `type` slot is read.
	const record = value as Readonly<Record<string, AstSlotValue>>

	if (!('type' in record)) return false

	const slot = record['type']

	if (slot === null || slot === undefined || slot instanceof Object) return false

	return String(slot) === slot
}

/** Child nodes of a node, per the source's visitor keys (which exclude parent pointers). */
function childNodes(context: Context, node: ESTree.Node): ESTree.Node[] {
	// SAFETY: visitor keys name the child slots for this node type; the record view reads those slots.
	const record = node as ESTree.Node & Readonly<Record<string, AstSlotValue>>
	const children: ESTree.Node[] = []

	for (const key of context.sourceCode.visitorKeys[node.type] ?? []) {
		const child = record[key]

		if (isNode(child)) children.push(child)
		else if (Array.isArray(child)) {
			for (const item of child) {
				if (isNode(item)) children.push(item)
			}
		}
	}

	return children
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

/** True for specifiers resolving inside this repo (relative, `#/`, `@/`, `src/`, absolute). */
export function isPathLikeSource(source: string): boolean {
	return (
		source.startsWith('./') ||
		source.startsWith('../') ||
		source.startsWith('#/') ||
		source.startsWith('@/') ||
		source.startsWith('/') ||
		source.startsWith('src/') ||
		source === '.' ||
		source === '..'
	)
}

/** True when a binding is written after its initializer (reassignment, compound assignment). */
export function hasReassignment(variable: Variable): boolean {
	return variable.references.some((reference) => reference.isWrite() && !reference.init)
}

/** The initializer of a simple `const` binding (no reassignment), or null for any other binding. */
export function constInitializer(variable: Variable): ESTree.Expression | null {
	if (hasReassignment(variable)) return null

	for (const definition of variable.defs) {
		if (
			definition.type === 'Variable' &&
			definition.node.type === 'VariableDeclarator' &&
			definition.node.id.type === 'Identifier' &&
			definition.node.parent.type === 'VariableDeclaration' &&
			definition.node.parent.kind === 'const' &&
			definition.node.init !== null
		)
			return definition.node.init
	}

	return null
}

/** Expressions assigned to a variable after its declaration (`b = ...` rights). */
export function assignmentRights(variable: Variable): ESTree.Expression[] {
	const rights: ESTree.Expression[] = []

	for (const reference of variable.references) {
		if (!reference.isWrite() || reference.init) continue

		const parent = reference.identifier.parent

		if (parent.type === 'AssignmentExpression' && parent.left === reference.identifier)
			rights.push(parent.right)
	}

	return rights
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

/**
 * The values a function returns: its expression body, or every `return`
 * argument in its own body (nested functions excluded).
 */
export function returnExpressionsOf(context: Context, fn: FunctionNode): ESTree.Expression[] {
	const {body} = fn

	if (body === null) return []

	if (body.type !== 'BlockStatement') return [body]

	const returns: ESTree.Expression[] = []
	const seen = new Set<ESTree.Node>()

	const visitNode = (node: ESTree.Node): void => {
		if (seen.has(node)) return
		seen.add(node)

		if (node.type === 'ReturnStatement' && node.argument) returns.push(node.argument)

		for (const child of childNodes(context, node)) {
			if (!isFunctionNode(child)) visitNode(child)
		}
	}

	visitNode(body)

	return returns
}

/**
 * Function nodes a local callable *trustedly* resolves to: a never-reassigned
 * function declaration, a `const` arrow/function bound to the name, or a const
 * alias of either. A `let`/reassigned binding is not trusted (its value at a
 * call site is not the declared one) and resolves to an empty list, as do
 * imported or otherwise untraceable callables.
 */
export function localFunctionNodes(
	context: Context,
	expression: ESTree.Expression,
	seen: ReadonlySet<Variable> = new Set(),
): FunctionNode[] {
	const unwrapped = unwrapExpression(expression)

	if (isFunctionNode(unwrapped)) return [unwrapped]

	if (unwrapped.type !== 'Identifier') return []

	const variable = resolveVariable(context.sourceCode, unwrapped)

	if (!variable || seen.has(variable) || hasReassignment(variable)) return []

	const nextSeen = new Set(seen)
	nextSeen.add(variable)

	const nodes: FunctionNode[] = []

	for (const definition of variable.defs) {
		if (definition.type === 'FunctionName' && isFunctionNode(definition.node)) {
			nodes.push(definition.node)
			continue
		}

		if (
			definition.type === 'Variable' &&
			definition.node.type === 'VariableDeclarator' &&
			definition.node.id.type === 'Identifier' &&
			definition.node.parent.type === 'VariableDeclaration' &&
			definition.node.parent.kind === 'const' &&
			definition.node.init !== null
		) {
			const init = unwrapExpression(definition.node.init)

			if (isFunctionNode(init)) nodes.push(init)
			else nodes.push(...localFunctionNodes(context, init, nextSeen))
		}
	}

	return nodes
}
