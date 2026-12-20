import {defineRule} from '@oxlint/plugins'
import type {Context, ESTree} from '@oxlint/plugins'

import {importedName, resolveVariable, unwrapSyntax} from '../../shared/estree.ts'

function isRawSqlHelper(filename: string): boolean {
	return filename.replaceAll('\\', '/').endsWith('src/db/helpers/raw-sql.ts')
}

function isDrizzleSqlSource(source: string): boolean {
	return (
		source === 'drizzle-orm' ||
		source === 'drizzle-orm/sql' ||
		source.startsWith('drizzle-orm/sql/')
	)
}

function drizzleImportKind(
	context: Context,
	identifier: ESTree.IdentifierReference,
): 'sql' | 'namespace' | null {
	const variable = resolveVariable(context.sourceCode, identifier)

	for (const definition of variable?.defs ?? []) {
		if (
			definition.type !== 'ImportBinding' ||
			definition.parent?.type !== 'ImportDeclaration' ||
			!isDrizzleSqlSource(definition.parent.source.value)
		)
			continue

		if (definition.node.type === 'ImportSpecifier' && importedName(definition.node) === 'sql')
			return 'sql'

		if (definition.node.type === 'ImportNamespaceSpecifier') return 'namespace'
	}

	return null
}

function hasStaticProperty(member: ESTree.MemberExpression, name: string): boolean {
	if (!member.computed)
		return member.property.type === 'Identifier' && member.property.name === name

	return member.property.type === 'Literal' && member.property.value === name
}

function isRawSqlMethod(member: ESTree.MemberExpression): boolean {
	return hasStaticProperty(member, 'raw') || hasStaticProperty(member, 'identifier')
}

/**
 * Computed dispatch whose method name is not a static string literal cannot be
 * checked against the raw/identifier allowlist, so it fails closed on a
 * resolved Drizzle sql receiver.
 */
function isDynamicComputedMethod(member: ESTree.MemberExpression): boolean {
	return member.computed && member.property.type !== 'Literal'
}

/**
 * Keep non-parameterized `sql.raw` and `sql.identifier` calls inside
 * `src/db/helpers/raw-sql.ts`. Matches direct Drizzle `sql` imports, import
 * aliases, and namespace `sql` members. Dynamic computed method calls on those
 * receivers fail closed because their names cannot be checked against the
 * allowlist. Local aliases, destructuring, and re-exports are outside this
 * shallow backstop.
 */
export const noRawSqlOutsideHelperRule = defineRule({
	meta: {
		type: 'problem',
		docs: {
			description:
				'Keep sql.raw and sql.identifier inside src/db/helpers/raw-sql.ts behind narrow helper exports.',
		},
		messages: {
			rawSqlOutsideHelper:
				'Keep `sql.raw` and `sql.identifier` inside `src/db/helpers/raw-sql.ts` behind a narrow, validated helper export; dynamic computed Drizzle `sql` method dispatch is rejected too. Use parameterized `sql` templates at the call site.',
		},
	},
	create(context) {
		if (isRawSqlHelper(context.filename)) return {}

		function report(node: ESTree.CallExpression) {
			context.report({node, messageId: 'rawSqlOutsideHelper'})
		}

		return {
			CallExpression(node) {
				const callee = unwrapSyntax(node.callee)

				if (
					callee.type !== 'MemberExpression' ||
					(!isRawSqlMethod(callee) && !isDynamicComputedMethod(callee))
				)
					return

				const receiver = unwrapSyntax(callee.object)

				if (receiver.type === 'Identifier') {
					if (drizzleImportKind(context, receiver) === 'sql') report(node)

					return
				}

				if (receiver.type !== 'MemberExpression' || !hasStaticProperty(receiver, 'sql')) return

				const namespace = unwrapSyntax(receiver.object)

				if (
					namespace.type === 'Identifier' &&
					drizzleImportKind(context, namespace) === 'namespace'
				)
					report(node)
			},
		}
	},
})
