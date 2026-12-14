import {defineRule} from '@oxlint/plugins'
import type {ESTree} from '@oxlint/plugins'

const GUARD_NAMES = new Set(['requireAuth', 'requireAnon', 'requireAnonRegistered'])

type ChainInspection = {
	readonly isServerFn: boolean
	readonly hasGuard: boolean
	readonly uninspectable: boolean
}

type MiddlewareInspection = {
	readonly hasGuard: boolean
	readonly uninspectable: boolean
}

/** The static property name of a non-computed member expression. */
function memberName(member: ESTree.MemberExpression): string | null {
	if (member.computed) return null

	if (member.property.type !== 'Identifier') return null

	return member.property.name
}

function isHandlerCall(call: ESTree.CallExpression): boolean {
	if (call.callee.type !== 'MemberExpression') return false

	return memberName(call.callee) === 'handler'
}

/**
 * Inspect one `.middleware(...)` argument. A guard anywhere in the literal array
 * passes; a spread without a guard is uninspectable, so the rule fails closed.
 */
function inspectMiddleware(
	argument: ESTree.Argument | undefined,
	guardNames: ReadonlySet<string>,
): MiddlewareInspection {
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
			if (guardNames.has(element.name)) hasGuard = true
			continue
		}

		if (element.type === 'MemberExpression') {
			const name = memberName(element)

			if (name !== null && guardNames.has(name)) {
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

/** Walk a `.handler(...)` chain back to its root and collect its middleware arrays. */
function inspectChain(
	handlerCall: ESTree.CallExpression,
	createFnNames: ReadonlySet<string>,
	guardNames: ReadonlySet<string>,
): ChainInspection {
	let current: ESTree.CallExpression = handlerCall
	let isServerFn = false
	let hasGuard = false
	let uninspectable = false

	for (;;) {
		const callee: ESTree.Expression = current.callee

		if (callee.type === 'Identifier') {
			if (createFnNames.has(callee.name)) isServerFn = true
			break
		}

		if (callee.type !== 'MemberExpression') break

		const name = memberName(callee)

		if (name === null) break

		if (name === 'middleware') {
			const inspection = inspectMiddleware(current.arguments[0], guardNames)
			hasGuard ||= inspection.hasGuard
			uninspectable ||= inspection.uninspectable
		}

		const object: ESTree.Expression = callee.object

		if (object.type !== 'CallExpression') break

		current = object
	}

	return {isServerFn, hasGuard, uninspectable}
}

/**
 * Every `createServerFn` chain includes a guard: `requireAuth`, `requireAnon`, or
 * `requireAnonRegistered`. A guardless endpoint is the exception, and it carries a
 * disable comment on the declaration with the reason, so the decision stays
 * visible in review.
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
		const guardNames = new Set(GUARD_NAMES)
		const createFnNames = new Set(['createServerFn'])

		function registerImport(node: ESTree.ImportDeclaration): void {
			for (const specifier of node.specifiers) {
				if (specifier.type !== 'ImportSpecifier') continue

				const imported = specifier.imported
				const importedName = imported.type === 'Identifier' ? imported.name : imported.value

				if (GUARD_NAMES.has(importedName)) guardNames.add(specifier.local.name)

				if (importedName === 'createServerFn') createFnNames.add(specifier.local.name)
			}
		}

		return {
			Program(node) {
				for (const statement of node.body) {
					if (statement.type === 'ImportDeclaration') registerImport(statement)
				}
			},
			VariableDeclarator(node) {
				const init = node.init

				if (init?.type !== 'CallExpression') return

				if (!isHandlerCall(init)) return

				const inspection = inspectChain(init, createFnNames, guardNames)

				if (!inspection.isServerFn || inspection.hasGuard) return

				context.report({
					node,
					messageId: inspection.uninspectable ? 'uninspectableGuard' : 'missingGuard',
				})
			},
		}
	},
})
