import {defineRule} from '@oxlint/plugins'
import type {ESTree} from '@oxlint/plugins'

import {memberName, unwrapExpression} from '../../shared/estree.ts'
import {inspectChain, type ChainState} from './_server-fn-guard/chain.ts'
import {extractedHandlerInspection} from './_server-fn-guard/handler.ts'

/**
 * Every server-fn `.handler` invocation includes a guard: `requireAuth`,
 * `requireAnon`, or `requireAnonRegistered`, imported from its real
 * middleware module at the project `src/` root (or a never-reassigned const
 * alias or destructuring of one). Dynamic namespace resolution accepts a
 * static namespace import or an awaited `import(...)`, never a Promise. A
 * guardless endpoint carries a disable comment on the declaration with the
 * reason, keeping the decision visible in review.
 *
 * Boundary: chains are walked through casts/await, const aliases, member-call
 * steps, conditional/logical branches, and local factories down to
 * `createServerFn(...)` from `@tanstack/react-start` or a repo wrapper.
 * Extracted `.handler` references are inspected at their call sites through
 * aliases, object/array destructuring (spread array elements remain out of
 * scope), conditional/logical branches, local function calls and returns, and
 * parameter/destructuring defaults; other untraceable extraction shapes fail
 * closed. Known non-builders (object/array/
 * literal values, bare-package builders, local factories with no
 * builder-shaped return) are ignored, but a member call on a local object or
 * array holder fails closed as uninspectable. Parameter, member, and imported
 * repo-path factories stay uninspectable. Dynamic handler names fail closed
 * only on an unguarded factory-rooted chain; dynamic member extraction is
 * inspected only when its base is factory-rooted.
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
