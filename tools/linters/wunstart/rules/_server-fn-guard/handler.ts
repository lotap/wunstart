import type {Context, ESTree, Variable} from '@oxlint/plugins'

import {
	assignmentRights,
	hasReassignment,
	memberName,
	patternKeyName,
	resolveVariable,
	unwrapExpression,
} from '../../../shared/estree.ts'
import {
	combineBranches,
	ignoredChain,
	inspectChain,
	isFactoryRooted,
	type ChainState,
} from './chain.ts'
import {constInitializer, localFunctionNodes, returnExpressionsOf} from './estree.ts'

/** Combine branch states, ignoring branches that are not handler extractions. */
function combineNullable(states: (ChainState | null)[]): ChainState | null {
	const present = states.filter((state): state is ChainState => state !== null)

	return present.length === 0 ? null : combineBranches(present)
}

/** Fail-closed state for an untraceable extraction value; obvious non-handlers stay ignored. */
function fallbackHandlerState(expression: ESTree.Expression): ChainState | null {
	const unwrapped = unwrapExpression(expression)

	if (
		unwrapped.type === 'Literal' ||
		unwrapped.type === 'ObjectExpression' ||
		unwrapped.type === 'ArrayExpression' ||
		unwrapped.type === 'FunctionExpression' ||
		unwrapped.type === 'ArrowFunctionExpression' ||
		unwrapped.type === 'ClassExpression' ||
		unwrapped.type === 'NewExpression' ||
		unwrapped.type === 'TemplateLiteral'
	)
		return null

	return {kind: 'unknown', factory: false}
}

/** Array element expressions statically assigned at `index` by a destructuring source, if traceable. */
function arrayElementExpressions(
	context: Context,
	expression: ESTree.Expression,
	index: number,
	seen: ReadonlySet<Variable> = new Set(),
	seenFunctions: ReadonlySet<ESTree.Node> = new Set(),
): ESTree.Expression[] | null {
	const unwrapped = unwrapExpression(expression)

	if (unwrapped.type === 'ArrayExpression') {
		let current = 0

		for (const element of unwrapped.elements) {
			if (element?.type === 'SpreadElement') return null

			if (current === index) return element === null ? [] : [element]
			current++
		}

		return []
	}

	if (unwrapped.type === 'Identifier') {
		const variable = resolveVariable(context.sourceCode, unwrapped)

		if (!variable || seen.has(variable)) return null
		const init = constInitializer(variable)

		if (init === null) return null
		const nextSeen = new Set(seen)
		nextSeen.add(variable)

		return arrayElementExpressions(context, init, index, nextSeen, seenFunctions)
	}

	if (unwrapped.type !== 'CallExpression') return null
	const functions = localFunctionNodes(context, unwrapped.callee)

	if (functions.length === 0) return null
	const results: ESTree.Expression[] = []
	let traced = false

	for (const fn of functions) {
		if (seenFunctions.has(fn)) continue
		const nextFunctions = new Set(seenFunctions)
		nextFunctions.add(fn)

		for (const returned of returnExpressionsOf(context, fn)) {
			const values = arrayElementExpressions(context, returned, index, seen, nextFunctions)

			if (values === null) continue
			traced = true
			results.push(...values)
		}
	}

	return traced ? results : null
}

/** Default expressions attached to a variable's own binding identifiers (`x = default`). */
function defaultInitializers(variable: Variable): ESTree.Expression[] {
	const defaults: ESTree.Expression[] = []

	for (const identifier of variable.identifiers) {
		const parent = identifier.parent

		if (parent.type === 'AssignmentPattern' && parent.left === identifier)
			defaults.push(parent.right)
	}

	return defaults
}

/**
 * Trace an expression that yields an extracted `.handler` reference: direct
 * member access, aliases, object/array destructuring, destructuring and
 * parameter defaults, conditional/logical branches, and local function calls
 * and returns. Returns null when the expression is not a handler extraction.
 */
function handlerReferenceState(
	context: Context,
	expression: ESTree.Expression,
	seen: ReadonlySet<Variable> = new Set(),
): ChainState | null {
	const unwrapped = unwrapExpression(expression)

	if (unwrapped.type === 'ConditionalExpression') {
		const consequent = handlerReferenceState(context, unwrapped.consequent, seen)
		const alternate = handlerReferenceState(context, unwrapped.alternate, seen)

		if (consequent === null && alternate === null) return null

		return combineNullable([
			consequent ?? fallbackHandlerState(unwrapped.consequent),
			alternate ?? fallbackHandlerState(unwrapped.alternate),
		])
	}

	if (unwrapped.type === 'LogicalExpression') {
		if (unwrapped.operator === '&&') {
			const right = handlerReferenceState(context, unwrapped.right, seen)

			return right
		}

		const left = handlerReferenceState(context, unwrapped.left, seen)
		const right = handlerReferenceState(context, unwrapped.right, seen)

		if (left === null && right === null) return null

		return combineNullable([
			left ?? fallbackHandlerState(unwrapped.left),
			right ?? fallbackHandlerState(unwrapped.right),
		])
	}

	if (unwrapped.type === 'SequenceExpression') {
		const last = unwrapped.expressions.at(-1)

		return last ? handlerReferenceState(context, last, seen) : null
	}

	if (unwrapped.type === 'MemberExpression') {
		const name = memberName(context, unwrapped)

		if (name === 'call' || name === 'apply' || name === 'bind')
			return handlerReferenceState(context, unwrapped.object, seen) === null ? null : ignoredChain

		if (name === 'handler') return inspectChain(context, unwrapped.object, seen)

		if (name === null) {
			const base = inspectChain(context, unwrapped.object, seen)

			if (base.kind === 'guarded') return base

			if (isFactoryRooted(base)) return {kind: 'unknown', factory: true}
		}

		return null
	}

	if (unwrapped.type === 'CallExpression') {
		const functions = localFunctionNodes(context, unwrapped.callee)

		if (functions.length === 0) return null
		const callee = unwrapExpression(unwrapped.callee)

		const calleeVariable =
			callee.type === 'Identifier' ? resolveVariable(context.sourceCode, callee) : null

		const nextSeen = new Set(seen)

		if (calleeVariable) {
			if (seen.has(calleeVariable)) return null
			nextSeen.add(calleeVariable)
		}

		const branches: ChainState[] = []
		const returnedExpressions = functions.flatMap((fn) => returnExpressionsOf(context, fn))

		const resolved = returnedExpressions.map((returned) =>
			handlerReferenceState(context, returned, nextSeen),
		)

		const hasResolved = resolved.some((state) => state !== null)

		for (const [index, state] of resolved.entries()) {
			if (state !== null) {
				branches.push(state)
				continue
			}

			const returned = returnedExpressions[index]

			if (returned === undefined) continue

			if (!hasResolved && returned.type === 'Identifier') continue
			const fallback = fallbackHandlerState(returned)

			if (fallback !== null) branches.push(fallback)
		}

		return branches.length === 0 ? null : combineBranches(branches)
	}

	if (unwrapped.type !== 'Identifier') return null
	const variable = resolveVariable(context.sourceCode, unwrapped)

	if (!variable || seen.has(variable)) return null
	const nextSeen = new Set(seen)
	nextSeen.add(variable)
	const states: ChainState[] = []

	const collect = (state: ChainState | null) => {
		if (state !== null) states.push(state)
	}

	for (const definition of variable.defs) {
		if (definition.type !== 'Variable' || definition.node.type !== 'VariableDeclarator') continue
		const {id, init} = definition.node

		if (init === null) continue

		if (id.type === 'Identifier') {
			if (id.name === variable.name) collect(handlerReferenceState(context, init, nextSeen))
			continue
		}

		if (id.type === 'ObjectPattern') {
			for (const property of id.properties) {
				if (property.type !== 'Property') continue

				if (patternKeyName(context, property.key, property.computed) !== 'handler') continue

				const value =
					property.value.type === 'AssignmentPattern' ? property.value.left : property.value

				if (value.type === 'Identifier' && value.name === variable.name)
					collect(inspectChain(context, init, nextSeen))
			}

			continue
		}

		if (id.type === 'ArrayPattern') {
			for (const [index, element] of id.elements.entries()) {
				if (element === null) continue
				const binding = element.type === 'AssignmentPattern' ? element.left : element

				if (binding.type !== 'Identifier' || binding.name !== variable.name) continue
				const values = arrayElementExpressions(context, init, index, nextSeen)

				if (values === null) continue

				for (const value of values)
					collect(handlerReferenceState(context, value, nextSeen) ?? fallbackHandlerState(value))
			}
		}
	}

	for (const fallback of defaultInitializers(variable))
		collect(handlerReferenceState(context, fallback, nextSeen) ?? fallbackHandlerState(fallback))

	for (const write of assignmentRights(context, variable)) {
		if (write.kind === 'value') collect(handlerReferenceState(context, write.right, nextSeen))
		else if (write.key === 'handler') collect(inspectChain(context, write.right, nextSeen))
	}

	if (states.length === 0) return null
	const combined = combineBranches(states)

	return hasReassignment(variable) && combined.kind !== 'ignored'
		? {kind: 'unknown', factory: isFactoryRooted(combined)}
		: combined
}

/**
 * Inspect a call through an extracted handler reference (`const h = b.handler`,
 * destructured, aliased, conditional/logical, local-call return, or via
 * `.call`/`.apply`/`.bind`). Static `.handler` extraction mirrors a direct
 * `.handler` call; dynamic member extraction is candidate-shaped only on a
 * factory-rooted base, so generic `handlers[m]` dispatch stays unflagged.
 * Returns null when the callee is not an extraction.
 */
export function extractedHandlerInspection(
	context: Context,
	callee: ESTree.Expression,
	seen: ReadonlySet<Variable> = new Set(),
): ChainState | null {
	const unwrapped = unwrapExpression(callee)

	if (unwrapped.type === 'MemberExpression') {
		const name = memberName(context, unwrapped)

		return name === 'call' || name === 'apply' || name === 'bind'
			? extractedHandlerInspection(context, unwrapped.object, seen)
			: null
	}

	return handlerReferenceState(context, unwrapped, seen)
}
