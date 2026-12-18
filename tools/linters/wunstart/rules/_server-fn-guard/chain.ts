import type {Context, ESTree, Variable} from '@oxlint/plugins'

import {
	hasReassignment,
	memberName,
	resolveVariable,
	unwrapExpression,
} from '../../../shared/estree.ts'
import {constInitializer, localFunctionNodes, returnExpressionsOf} from './estree.ts'
import {isBarePackageVariable, isCreateServerFnFactory} from './factory.ts'
import {isGuardExpression} from './guards.ts'

type MiddlewareInspection = {hasGuard: boolean; uninspectable: boolean}

/** Inspect one `.middleware(...)` argument: any guard passes; unknown non-identifiers fail closed. */
function inspectMiddleware(
	context: Context,
	argument: ESTree.Argument | undefined,
): MiddlewareInspection {
	if (argument?.type !== 'ArrayExpression') return {hasGuard: false, uninspectable: true}
	let hasGuard = false
	let uninspectable = false

	for (const element of argument.elements) {
		if (element === null) continue

		if (element.type === 'SpreadElement') {
			uninspectable = true
			continue
		}

		if (isGuardExpression(context, element)) {
			hasGuard = true
			continue
		}

		if (element.type !== 'Identifier') uninspectable = true
	}

	return {hasGuard, uninspectable}
}

/**
 * `ignored`: known non-builder receiver (bare-package builder, literal, local
 * function with no builder-shaped return). `guarded`: a validated guard is
 * present; `factory` records a builder root for computed-method checks.
 * `missing`: traceable factory chain without a guard. `unknown`: plausible
 * untraceable receiver, reported on direct `.handler` calls; `factory` marks
 * a mixed/unknown chain with a builder branch.
 */
export type ChainState =
	| {kind: 'ignored'}
	| {kind: 'guarded'; factory: boolean}
	| {kind: 'missing'}
	| {kind: 'unknown'; factory: boolean}

export const ignoredChain: ChainState = {kind: 'ignored'}
const missingChain: ChainState = {kind: 'missing'}

export function isFactoryRooted(state: ChainState): boolean {
	return (
		state.kind === 'missing' ||
		((state.kind === 'guarded' || state.kind === 'unknown') && state.factory)
	)
}

/**
 * Ignored branches drop out; any untraceable branch fails closed; a missing
 * guard on any traceable branch stays missing; otherwise the chain is guarded.
 */
export function combineBranches(branches: ChainState[]): ChainState {
	const active = branches.filter((branch) => branch.kind !== 'ignored')

	if (active.length === 0) return ignoredChain

	const factory = active.some(isFactoryRooted)

	if (active.some((branch) => branch.kind === 'unknown')) return {kind: 'unknown', factory}

	if (active.some((branch) => branch.kind === 'missing')) return missingChain

	return {kind: 'guarded', factory}
}

/**
 * A validated guard anywhere satisfies the chain; otherwise unknown middleware
 * on an unguarded traceable chain makes it uninspectable, and known middleware
 * preserves the base state.
 */
function applyMiddleware(base: ChainState, middleware: MiddlewareInspection): ChainState {
	if (base.kind === 'ignored') return ignoredChain

	if (middleware.hasGuard) return {kind: 'guarded', factory: isFactoryRooted(base)}

	if (base.kind === 'guarded') return base

	if (base.kind === 'missing')
		return middleware.uninspectable ? {kind: 'unknown', factory: true} : base

	return base
}

/**
 * True when an expression resolves to a local object or array literal (directly,
 * through a const alias, a branch, or a local call returning one). Used to fail
 * closed when a chain steps through a member call on such a holder: the member
 * may be a builder factory.
 */
function isLocalHolderValue(
	context: Context,
	expression: ESTree.Expression,
	seen: ReadonlySet<Variable> = new Set(),
	seenFunctions: ReadonlySet<ESTree.Node> = new Set(),
): boolean {
	const unwrapped = unwrapExpression(expression)

	if (unwrapped.type === 'ObjectExpression' || unwrapped.type === 'ArrayExpression') return true

	if (unwrapped.type === 'ConditionalExpression')
		return (
			isLocalHolderValue(context, unwrapped.consequent, seen, seenFunctions) ||
			isLocalHolderValue(context, unwrapped.alternate, seen, seenFunctions)
		)

	if (unwrapped.type === 'LogicalExpression')
		return (
			isLocalHolderValue(context, unwrapped.left, seen, seenFunctions) ||
			isLocalHolderValue(context, unwrapped.right, seen, seenFunctions)
		)

	if (unwrapped.type === 'CallExpression') {
		const functions = localFunctionNodes(context, unwrapped.callee)

		return functions.some((fn) => {
			if (seenFunctions.has(fn)) return false
			const nextFunctions = new Set(seenFunctions)
			nextFunctions.add(fn)

			return returnExpressionsOf(context, fn).some((returned) =>
				isLocalHolderValue(context, returned, seen, nextFunctions),
			)
		})
	}

	if (unwrapped.type !== 'Identifier') return false
	const variable = resolveVariable(context.sourceCode, unwrapped)

	if (!variable || seen.has(variable)) return false
	const init = constInitializer(variable)

	if (init === null) return false
	const nextSeen = new Set(seen)
	nextSeen.add(variable)

	return isLocalHolderValue(context, init, nextSeen, seenFunctions)
}

const NON_BUILDER_TYPES = new Set<ESTree.Node['type']>([
	'ObjectExpression',
	'ArrayExpression',
	'Literal',
	'TemplateLiteral',
	'FunctionExpression',
	'ArrowFunctionExpression',
	'ClassExpression',
	'NewExpression',
	'ThisExpression',
	'Super',
])

/**
 * Walk a builder chain through casts/await, const aliases, member-call steps
 * (collecting `.middleware` guards), conditional/logical branches, and local
 * factories. Known non-builder expressions are ignored; other untraceable
 * expressions are `unknown` (fail closed on `.handler`).
 */
export function inspectChain(
	context: Context,
	expression: ESTree.Expression,
	seen: ReadonlySet<Variable> = new Set(),
): ChainState {
	const unwrapped = unwrapExpression(expression)

	if (unwrapped.type === 'AwaitExpression') return inspectChain(context, unwrapped.argument, seen)

	if (unwrapped.type === 'ConditionalExpression')
		return combineBranches([
			inspectChain(context, unwrapped.consequent, seen),
			inspectChain(context, unwrapped.alternate, seen),
		])

	if (unwrapped.type === 'LogicalExpression')
		return combineBranches([
			inspectChain(context, unwrapped.left, seen),
			inspectChain(context, unwrapped.right, seen),
		])

	if (NON_BUILDER_TYPES.has(unwrapped.type)) return ignoredChain

	if (unwrapped.type === 'Identifier') {
		const variable = resolveVariable(context.sourceCode, unwrapped)

		if (!variable) return {kind: 'unknown', factory: false}

		if (isBarePackageVariable(variable)) return ignoredChain

		if (seen.has(variable) || hasReassignment(variable)) return {kind: 'unknown', factory: false}

		const init = constInitializer(variable)

		if (init === null) return {kind: 'unknown', factory: false}

		const nextSeen = new Set(seen)
		nextSeen.add(variable)

		return inspectChain(context, init, nextSeen)
	}

	if (unwrapped.type !== 'CallExpression') return {kind: 'unknown', factory: false}

	if (isCreateServerFnFactory(context, unwrapped.callee)) return missingChain

	const callee = unwrapExpression(unwrapped.callee)

	if (callee.type === 'MemberExpression') {
		const base = inspectChain(context, callee.object, seen)

		if (base.kind === 'ignored') {
			// A member call on a local object or array holder may be a builder
			// factory; fail closed instead of silently ignoring the chain.
			if (isLocalHolderValue(context, callee.object)) return {kind: 'unknown', factory: false}

			return base
		}

		if (memberName(context, callee) !== 'middleware') return base

		return applyMiddleware(base, inspectMiddleware(context, unwrapped.arguments[0]))
	}

	const calleeVariable =
		callee.type === 'Identifier' ? resolveVariable(context.sourceCode, callee) : null

	if (calleeVariable && isBarePackageVariable(calleeVariable)) return ignoredChain

	if (calleeVariable && seen.has(calleeVariable)) return {kind: 'unknown', factory: false}

	const nextSeen = new Set(seen)

	if (calleeVariable) nextSeen.add(calleeVariable)

	const functions = localFunctionNodes(context, unwrapped.callee)

	if (functions.length === 0) return {kind: 'unknown', factory: false}

	const branches = functions.flatMap((fn) =>
		returnExpressionsOf(context, fn).map((returned) => inspectChain(context, returned, nextSeen)),
	)

	return branches.length === 0 ? ignoredChain : combineBranches(branches)
}
