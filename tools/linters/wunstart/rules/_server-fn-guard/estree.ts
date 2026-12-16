import type {Context, ESTree, Variable} from '@oxlint/plugins'

import {hasReassignment, resolveVariable, unwrapExpression} from '../../../shared/estree.ts'

export type FunctionNode = ESTree.Function | ESTree.ArrowFunctionExpression

/** True for function declarations, function expressions, and arrow functions. */
function isFunctionNode(node: ESTree.Node): node is FunctionNode {
	return (
		node.type === 'FunctionDeclaration' ||
		node.type === 'FunctionExpression' ||
		node.type === 'ArrowFunctionExpression'
	)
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
