import {defineRule} from '@oxlint/plugins'
import type {Context, ESTree, Variable} from '@oxlint/plugins'

import {importedName, resolveVariable, staticMemberName} from '../../shared/estree.ts'

const GUARD_NAMES = new Set(['requireAuth', 'requireAnon', 'requireAnonRegistered'])

type Inspection = {
	isServerFn: boolean
	hasGuard: boolean
	uninspectable: boolean
}

const emptyInspection = (): Inspection => ({
	isServerFn: false,
	hasGuard: false,
	uninspectable: false,
})

/** True for a named import of one of the guard middlewares, including aliases. */
function isGuardImport(variable: Variable): boolean {
	return variable.defs.some((definition) => {
		if (
			definition.type !== 'ImportBinding' ||
			definition.parent?.type !== 'ImportDeclaration' ||
			definition.node.type !== 'ImportSpecifier'
		)
			return false

		return GUARD_NAMES.has(importedName(definition.node))
	})
}

function isNamespaceImport(variable: Variable): boolean {
	return variable.defs.some(
		(definition) =>
			definition.type === 'ImportBinding' &&
			definition.parent?.type === 'ImportDeclaration' &&
			definition.node.type === 'ImportNamespaceSpecifier',
	)
}

function identifierVariable(context: Context, node: ESTree.Expression): Variable | null {
	return node.type === 'Identifier' ? resolveVariable(context.sourceCode, node) : null
}

/** True for `createServerFn`, its import aliases, namespace members, and local aliases. */
function isCreateServerFnFactory(
	context: Context,
	expression: ESTree.Expression,
	seen: ReadonlySet<Variable> = new Set(),
): boolean {
	if (expression.type === 'Identifier') {
		const variable = resolveVariable(context.sourceCode, expression)

		if (!variable) return expression.name === 'createServerFn'

		if (seen.has(variable)) return false

		const nextSeen = new Set(seen)
		nextSeen.add(variable)

		return variable.defs.some((definition) => {
			if (definition.type === 'ImportBinding') {
				return (
					definition.parent?.type === 'ImportDeclaration' &&
					definition.node.type === 'ImportSpecifier' &&
					importedName(definition.node) === 'createServerFn'
				)
			}

			return (
				definition.type === 'Variable' &&
				definition.node.type === 'VariableDeclarator' &&
				definition.node.id.type === 'Identifier' &&
				definition.node.init !== null &&
				isCreateServerFnFactory(context, definition.node.init, nextSeen)
			)
		})
	}

	if (expression.type === 'MemberExpression') {
		if (staticMemberName(expression) !== 'createServerFn') return false

		const owner = identifierVariable(context, expression.object)

		return owner !== null && isNamespaceImport(owner)
	}

	return false
}

/** Inspect one `.middleware(...)` argument. A guard anywhere passes; an unknown entry fails closed. */
function inspectMiddleware(
	context: Context,
	argument: ESTree.Argument | undefined,
): Pick<Inspection, 'hasGuard' | 'uninspectable'> {
	if (argument?.type !== 'ArrayExpression') {
		return {hasGuard: false, uninspectable: true}
	}

	let hasGuard = false
	let uninspectable = false

	for (const element of argument.elements) {
		if (element === null) continue

		if (element.type === 'SpreadElement') {
			uninspectable = true
			continue
		}

		if (element.type === 'Identifier') {
			const variable = resolveVariable(context.sourceCode, element)

			if (variable && isGuardImport(variable)) hasGuard = true
			continue
		}

		if (element.type === 'MemberExpression') {
			const propertyName = staticMemberName(element)
			const namespace = identifierVariable(context, element.object)

			if (
				propertyName !== null &&
				GUARD_NAMES.has(propertyName) &&
				namespace !== null &&
				isNamespaceImport(namespace)
			) {
				hasGuard = true
			} else {
				uninspectable = true
			}

			continue
		}

		uninspectable = true
	}

	return {hasGuard, uninspectable}
}

/**
 * Inspect an expression chain rooted at a server-fn builder. Follows identifiers
 * back to their `const` initializers so a builder split across variables keeps
 * its accumulated middleware.
 */
function inspectExpression(
	context: Context,
	expression: ESTree.Expression,
	seen: ReadonlySet<Variable> = new Set(),
): Inspection {
	if (isCreateServerFnFactory(context, expression)) {
		return {...emptyInspection(), isServerFn: true}
	}

	if (expression.type === 'Identifier') {
		const variable = resolveVariable(context.sourceCode, expression)

		if (!variable || seen.has(variable)) return emptyInspection()

		const nextSeen = new Set(seen)
		nextSeen.add(variable)

		for (const definition of variable.defs) {
			if (
				definition.type === 'Variable' &&
				definition.node.type === 'VariableDeclarator' &&
				definition.node.id.type === 'Identifier' &&
				definition.node.init !== null
			) {
				return inspectExpression(context, definition.node.init, nextSeen)
			}
		}

		return emptyInspection()
	}

	if (expression.type !== 'CallExpression') return emptyInspection()

	if (isCreateServerFnFactory(context, expression.callee)) {
		return {...emptyInspection(), isServerFn: true}
	}

	if (expression.callee.type !== 'MemberExpression') return emptyInspection()

	const base = inspectExpression(context, expression.callee.object, seen)
	const method = staticMemberName(expression.callee)

	if (method !== 'middleware') return base

	const middleware = inspectMiddleware(context, expression.arguments[0])

	return {
		isServerFn: base.isServerFn,
		hasGuard: base.hasGuard || middleware.hasGuard,
		uninspectable: base.uninspectable || middleware.uninspectable,
	}
}

/**
 * Every `createServerFn` chain includes a guard: `requireAuth`, `requireAnon`, or
 * `requireAnonRegistered`. A guardless endpoint is the exception, and it carries a
 * disable comment on the declaration with the reason, so the decision stays
 * visible in review. Guard names resolve from imports, including aliases and
 * namespace members.
 */
export const serverFnGuardRule = defineRule({
	meta: {
		type: 'problem',
		docs: {
			description: 'Require every server function chain to include a guard.',
		},
		messages: {
			missingGuard:
				'Server functions must include `requireAuth`, `requireAnon`, or `requireAnonRegistered` in `.middleware([...])`. For an intentional guardless endpoint, add `// oxlint-disable-next-line wunstart/server-fn-guard -- reason` above the declaration.',
			uninspectableGuard:
				'Cannot inspect this server function’s middleware. Use a literal `.middleware([...])` array with a guard, or add the disable comment with a reason.',
		},
	},
	create(context) {
		return {
			CallExpression(node) {
				if (node.callee.type !== 'MemberExpression') return

				if (staticMemberName(node.callee) !== 'handler') return

				const inspection = inspectExpression(context, node)

				if (!inspection.isServerFn || inspection.hasGuard) return

				context.report({
					node,
					messageId: inspection.uninspectable ? 'uninspectableGuard' : 'missingGuard',
				})
			},
		}
	},
})
