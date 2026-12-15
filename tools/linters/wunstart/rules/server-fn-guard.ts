import {defineRule} from '@oxlint/plugins'
import type {Context, ESTree, Variable} from '@oxlint/plugins'

import {
	assignmentRights,
	constInitializer,
	hasReassignment,
	importedName,
	isPathLikeSource,
	isStringLiteral,
	localFunctionNodes,
	memberName,
	patternKeyName,
	resolveVariable,
	returnExpressionsOf,
	unwrapExpression,
} from '../../shared/estree.ts'

type GuardName = 'requireAuth' | 'requireAnon' | 'requireAnonRegistered'

const GUARD_SOURCES: Record<GuardName, string> = {
	requireAuth: 'require-auth',
	requireAnon: 'require-anon',
	requireAnonRegistered: 'require-anon-registered',
}

function guardNameOf(name: string): GuardName | null {
	return name === 'requireAuth' || name === 'requireAnon' || name === 'requireAnonRegistered'
		? name
		: null
}

function projectSrcRoot(context: Context): string {
	const filename = context.filename.replaceAll('\\', '/')

	if (filename.startsWith('src/')) return 'src/'

	const index = filename.indexOf('/src/')

	return index >= 0 ? `${filename.slice(0, index + 1)}src/` : 'src/'
}

/** Resolve a repo import specifier to a path under the project `src/` root; bare packages return null. */
function normalizedImportPath(context: Context, source: string): string | null {
	const filename = context.filename.replaceAll('\\', '/')
	const srcRoot = projectSrcRoot(context)
	let raw: string

	if (source.startsWith('#/') || source.startsWith('@/')) raw = `${srcRoot}${source.slice(2)}`
	else if (source.startsWith('src/')) raw = `${srcRoot}${source.slice(4)}`
	else if (source.startsWith('/')) raw = source
	else if (source === '.' || source === '..' || isPathLikeSource(source)) {
		const directory = filename.slice(0, filename.lastIndexOf('/') + 1)
		raw = `${directory}${source}`
	} else return null

	const parts: string[] = []

	for (const part of raw.split('/')) {
		if (part === '' || part === '.') continue

		if (part === '..') parts.pop()
		else parts.push(part)
	}

	const normalized = `${raw.startsWith('/') ? '/' : ''}${parts.join('/')}`.replace(
		/\.(?:ts|tsx|js|jsx|mjs|cjs|mts|cts)$/u,
		'',
	)

	return normalized.endsWith('/index') ? normalized.slice(0, -'/index'.length) : normalized
}

/** True only for the middleware module defining `guardName` at the project `src/` root. */
function isRealGuardSource(context: Context, source: string, guardName: GuardName): boolean {
	const normalized = normalizedImportPath(context, source)

	if (normalized === null) return false

	return normalized === `${projectSrcRoot(context)}middleware/${GUARD_SOURCES[guardName]}`
}

function guardImportName(context: Context, variable: Variable): GuardName | null {
	for (const definition of variable.defs) {
		if (
			definition.type !== 'ImportBinding' ||
			definition.parent?.type !== 'ImportDeclaration' ||
			definition.node.type !== 'ImportSpecifier'
		)
			continue
		const name = guardNameOf(importedName(definition.node))

		if (name !== null && isRealGuardSource(context, definition.parent.source.value, name))
			return name
	}

	return null
}

/** Source specifier of a module namespace binding (static, alias, or awaited dynamic import). */
function namespaceImportSource(
	context: Context,
	expression: ESTree.Expression,
	seen: ReadonlySet<Variable> = new Set(),
): string | null {
	const unwrapped = unwrapExpression(expression)

	if (unwrapped.type === 'AwaitExpression')
		return namespaceImportSource(context, unwrapped.argument, seen)

	if (unwrapped.type === 'ImportExpression') {
		const {source} = unwrapped

		return source.type === 'Literal' && isStringLiteral(source) ? source.value : null
	}

	if (unwrapped.type !== 'Identifier') return null
	const variable = resolveVariable(context.sourceCode, unwrapped)

	if (!variable || seen.has(variable)) return null
	const nextSeen = new Set(seen)
	nextSeen.add(variable)

	for (const definition of variable.defs) {
		if (
			definition.type === 'ImportBinding' &&
			definition.parent?.type === 'ImportDeclaration' &&
			definition.node.type === 'ImportNamespaceSpecifier'
		)
			return definition.parent.source.value
	}

	const init = constInitializer(variable)

	return init === null ? null : namespaceImportSource(context, init, nextSeen)
}

/** True for `{guard}` destructured from a real guard-module namespace. */
function isDestructuredGuard(context: Context, variable: Variable): boolean {
	for (const definition of variable.defs) {
		if (definition.type !== 'Variable' || definition.node.type !== 'VariableDeclarator') continue
		const {id, init} = definition.node

		if (id.type !== 'ObjectPattern' || init === null) continue
		const sourceValue = namespaceImportSource(context, init)

		if (sourceValue === null) continue

		for (const property of id.properties) {
			if (property.type !== 'Property') continue

			const value =
				property.value.type === 'AssignmentPattern' ? property.value.left : property.value

			if (value.type !== 'Identifier' || value.name !== variable.name) continue
			const name = guardNameOf(patternKeyName(context, property.key, property.computed) ?? '')

			if (name !== null && isRealGuardSource(context, sourceValue, name)) return true
		}
	}

	return false
}

/**
 * True for a real guard import, namespace member, destructured namespace guard,
 * or a simple const alias of any of those.
 */
function isGuardExpression(
	context: Context,
	expression: ESTree.Expression,
	seen: ReadonlySet<Variable> = new Set(),
): boolean {
	const unwrapped = unwrapExpression(expression)

	if (unwrapped.type === 'AwaitExpression')
		return isGuardExpression(context, unwrapped.argument, seen)

	if (unwrapped.type === 'Identifier') {
		const variable = resolveVariable(context.sourceCode, unwrapped)

		if (!variable || seen.has(variable)) return false

		if (guardImportName(context, variable) !== null) return true
		const nextSeen = new Set(seen)
		nextSeen.add(variable)
		const init = constInitializer(variable)

		if (init !== null && isGuardExpression(context, init, nextSeen)) return true

		return isDestructuredGuard(context, variable)
	}

	if (unwrapped.type !== 'MemberExpression') return false
	const name = guardNameOf(memberName(context, unwrapped) ?? '')

	if (name === null) return false
	const source = namespaceImportSource(context, unwrapped.object)

	return source !== null && isRealGuardSource(context, source, name)
}

/** `@tanstack/react-start` (including subpaths) or a repo wrapper; unrelated bare packages are not. */
function isRealFactorySource(source: string): boolean {
	return (
		source === '@tanstack/react-start' ||
		source.startsWith('@tanstack/react-start/') ||
		isPathLikeSource(source)
	)
}

/**
 * True for `createServerFn` imports/aliases/namespace members; unrelated bare
 * packages and non-const aliases are rejected.
 */
function isCreateServerFnFactory(
	context: Context,
	expression: ESTree.Expression,
	seen: ReadonlySet<Variable> = new Set(),
): boolean {
	const unwrapped = unwrapExpression(expression)

	if (unwrapped.type === 'MemberExpression') {
		const source = namespaceImportSource(context, unwrapped.object)

		return (
			memberName(context, unwrapped) === 'createServerFn' &&
			source !== null &&
			isRealFactorySource(source)
		)
	}

	if (unwrapped.type !== 'Identifier') return false
	const variable = resolveVariable(context.sourceCode, unwrapped)

	if (!variable) return unwrapped.name === 'createServerFn'

	if (seen.has(variable) || hasReassignment(variable)) return false

	for (const definition of variable.defs) {
		if (
			definition.type === 'ImportBinding' &&
			definition.parent?.type === 'ImportDeclaration' &&
			definition.node.type === 'ImportSpecifier' &&
			importedName(definition.node) === 'createServerFn' &&
			isRealFactorySource(definition.parent.source.value)
		)
			return true
	}

	const init = constInitializer(variable)

	if (init === null) return false
	const nextSeen = new Set(seen)
	nextSeen.add(variable)

	return isCreateServerFnFactory(context, init, nextSeen)
}

/** True for an import from a bare package other than the real factory package. */
function isBarePackageVariable(variable: Variable): boolean {
	return variable.defs.some(
		(definition) =>
			definition.type === 'ImportBinding' &&
			definition.parent?.type === 'ImportDeclaration' &&
			!isPathLikeSource(definition.parent.source.value) &&
			!isRealFactorySource(definition.parent.source.value),
	)
}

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
type ChainState =
	| {kind: 'ignored'}
	| {kind: 'guarded'; factory: boolean}
	| {kind: 'missing'}
	| {kind: 'unknown'; factory: boolean}

const ignoredChain: ChainState = {kind: 'ignored'}
const missingChain: ChainState = {kind: 'missing'}

function isFactoryRooted(state: ChainState): boolean {
	return (
		state.kind === 'missing' ||
		((state.kind === 'guarded' || state.kind === 'unknown') && state.factory)
	)
}

/**
 * Ignored branches drop out; any untraceable branch fails closed; a missing
 * guard on any traceable branch stays missing; otherwise the chain is guarded.
 */
function combineBranches(branches: ChainState[]): ChainState {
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
function inspectChain(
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

		if (base.kind === 'ignored') return base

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

/**
 * Inspect a call through an extracted handler reference (`const h = b.handler`,
 * destructured, aliased, or via `.call`/`.apply`/`.bind`). Static `.handler`
 * extraction mirrors a direct `.handler` call; dynamic member extraction is
 * candidate-shaped only on a factory-rooted base, so generic `handlers[m]`
 * dispatch stays unflagged. Returns null when the callee is not an extraction.
 */
function extractedHandlerInspection(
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

	if (unwrapped.type !== 'Identifier') return null
	const variable = resolveVariable(context.sourceCode, unwrapped)

	if (!variable || seen.has(variable)) return null
	const nextSeen = new Set(seen)
	nextSeen.add(variable)
	const inspections: ChainState[] = []

	const collect = (init: ESTree.Expression) => {
		const target = unwrapExpression(init)

		if (target.type === 'MemberExpression') {
			const name = memberName(context, target)

			if (name === 'call' || name === 'apply' || name === 'bind') {
				// The bound call site is reported by the visitor; ignore the bound value.
				if (extractedHandlerInspection(context, target.object, nextSeen) !== null)
					inspections.push(ignoredChain)

				return
			}

			if (name === null) {
				const base = inspectChain(context, target.object, seen)

				if (base.kind === 'guarded') inspections.push(base)
				else if (isFactoryRooted(base)) inspections.push({kind: 'unknown', factory: true})

				return
			}

			if (name === 'handler') inspections.push(inspectChain(context, target.object, seen))

			return
		}

		if (target.type !== 'Identifier') return
		const aliased = extractedHandlerInspection(context, target, nextSeen)

		if (aliased !== null) inspections.push(aliased)
	}

	for (const definition of variable.defs) {
		if (definition.type !== 'Variable' || definition.node.type !== 'VariableDeclarator') continue
		const {id, init} = definition.node

		if (init === null) continue

		if (id.type === 'Identifier') {
			collect(init)
			continue
		}

		if (id.type !== 'ObjectPattern') continue

		for (const property of id.properties) {
			if (property.type !== 'Property') continue

			if (patternKeyName(context, property.key, property.computed) !== 'handler') continue

			const value =
				property.value.type === 'AssignmentPattern' ? property.value.left : property.value

			if (value.type === 'Identifier' && value.name === variable.name)
				inspections.push(inspectChain(context, init, seen))
		}
	}

	for (const right of assignmentRights(variable)) collect(right)

	if (inspections.length === 0) return null
	const combined = combineBranches(inspections)

	return hasReassignment(variable) && combined.kind !== 'ignored'
		? {kind: 'unknown', factory: isFactoryRooted(combined)}
		: combined
}

/**
 * Every server-fn `.handler` invocation includes a guard: `requireAuth`,
 * `requireAnon`, or `requireAnonRegistered`, imported from its real
 * middleware module at the project `src/` root (or a const alias of it). A
 * guardless endpoint carries a disable comment on the declaration with the
 * reason, keeping the decision visible in review.
 *
 * Boundary: chains are walked through casts/await, const aliases, member-call
 * steps, conditional/logical branches, and local factories down to
 * `createServerFn(...)` from `@tanstack/react-start` or a repo wrapper.
 * Extracted `.handler` references are inspected at their call sites. Known
 * non-builders (object/array/literal values, bare-package builders, local
 * factories with no builder-shaped return) are ignored; parameter, member, and
 * imported repo-path factories stay uninspectable. Dynamic handler names fail
 * closed only on an unguarded factory-rooted chain; dynamic member extraction
 * is inspected only when its base is factory-rooted.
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
		const reportChain = (node: ESTree.CallExpression, state: ChainState) => {
			if (state.kind === 'ignored' || state.kind === 'guarded') return

			context.report({
				node,
				messageId: state.kind === 'missing' ? 'missingGuard' : 'uninspectableGuard',
			})
		}

		const reportDynamicMethod = (node: ESTree.CallExpression, state: ChainState) => {
			if (state.kind === 'missing' || (state.kind === 'unknown' && state.factory))
				context.report({node, messageId: 'uninspectableGuard'})
		}

		return {
			CallExpression(node) {
				const extracted = extractedHandlerInspection(context, node.callee)

				if (extracted !== null) {
					reportChain(node, extracted)

					return
				}

				const callee = unwrapExpression(node.callee)

				if (callee.type !== 'MemberExpression') return
				const method = memberName(context, callee)

				if (method === 'handler') {
					reportChain(node, inspectChain(context, callee.object))

					return
				}

				if (method === 'call' || method === 'apply' || method === 'bind') {
					const inner = unwrapExpression(callee.object)

					if (inner.type === 'MemberExpression') {
						const innerName = memberName(context, inner)

						if (innerName === 'handler') reportChain(node, inspectChain(context, inner.object))
						else if (innerName === null)
							reportDynamicMethod(node, inspectChain(context, inner.object))
					}

					return
				}

				if (method === null) reportDynamicMethod(node, inspectChain(context, callee.object))
			},
		}
	},
})
