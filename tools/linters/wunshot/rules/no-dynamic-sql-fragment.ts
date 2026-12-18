import {defineRule} from '@oxlint/plugins'

import {classifySqlValue} from './_no-dynamic-sql-fragment/classify-sql.ts'
import {isStaticArgument} from './_no-dynamic-sql-fragment/static-expression.ts'

/**
 * Ban dynamic arguments to drizzle `sql.raw` / `sql.identifier`, including
 * direct computed access and const aliases/direct destructuring of `sql`.
 *
 * Scope: a syntactic backstop for direct calls through the `drizzle-orm`
 * import, literal `import('drizzle-orm')`, const aliases/direct object
 * destructuring (including nested property paths), and syntax-only TS
 * casts/optional chains. Sequence
 * callees classify by their final expression. Non-const or reassigned
 * bindings, assignment writes (including object destructuring assignment
 * targets), and unresolvable computed destructuring keys are indirect
 * routing: a mutable binding is not a const alias. `.call`/`.apply`/`.bind`
 * and computed access on a method (`sql.raw[key]`) or namespace
 * (`drizzle[method].raw`) are rejected as indirect method calls.
 *
 * Out of scope (review-enforced; keep `sql` imports direct): wrapper modules
 * and re-exports, `require`/nonliteral module loading, parameters, holders,
 * conditionals, function returns, array destructuring, and `.bind`-fed/spread
 * aliases beyond the const surface.
 * Unrelated `raw`/`identifier` functions and unresolvable receivers stay
 * unflagged. Static arguments are literals, templates/concatenations over
 * static text, imported identifiers (opaque static values), module-level const
 * bindings whose initializer chain is static text, or TS casts of those;
 * member expressions, calls, conditionals, and local variables are not static.
 */
export const noDynamicSqlFragmentRule = defineRule({
	meta: {
		type: 'problem',
		docs: {
			description:
				'Disallow dynamic arguments to drizzle `sql.raw` / `sql.identifier` and non-const or indirect routing of `sql`; use the direct import with static text.',
		},
		messages: {
			dynamicSqlFragment:
				'`sql.{{method}}` splices its argument into SQL. Pass a string literal, static template/concatenation, module-level const of static text, or import, or bind the value with `sql.placeholder`.',
			indirectSqlFragment:
				'`sql.{{method}}` must be called directly on the const `drizzle-orm` `sql` import (const aliases and direct destructuring allowed). A non-const/reassigned binding, assignment write, `.call`/`.apply`/`.bind`, or computed access on a method routes `sql` indirectly; call the method directly with a static argument.',
		},
	},
	create(context) {
		return {
			CallExpression(node) {
				const callee = classifySqlValue(context, node.callee)

				if (!callee) return

				if (callee.kind === 'indirectMethod') {
					context.report({
						node,
						messageId: 'indirectSqlFragment',
						data: {method: callee.method},
					})

					return
				}

				if (callee.kind !== 'method' && callee.kind !== 'dynamicMember') return
				const method = callee.kind === 'dynamicMember' ? '[computed]' : callee.method
				const [argument] = node.arguments

				if (argument !== undefined && isStaticArgument(context, argument)) return

				context.report({
					node,
					messageId: 'dynamicSqlFragment',
					data: {method},
				})
			},
		}
	},
})
