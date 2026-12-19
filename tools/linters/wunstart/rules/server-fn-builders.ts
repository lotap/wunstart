import {defineRule} from '@oxlint/plugins'
import type {ESTree} from '@oxlint/plugins'

const START_SOURCES = new Set(['@tanstack/react-start', '@tanstack/start-client-core'])
const CREATE_SERVER_FN = 'createServerFn'

function isBuilderModule(filename: string): boolean {
	return filename.replaceAll('\\', '/').endsWith('src/server-fns/_create-server-fn.ts')
}

function isTypeOnlyImport(node: ESTree.ImportDeclaration): boolean {
	if (node.importKind === 'type') return true

	return (
		node.specifiers.length > 0 &&
		node.specifiers.every(
			(specifier) => specifier.type === 'ImportSpecifier' && specifier.importKind === 'type',
		)
	)
}

function importedName(specifier: ESTree.ImportSpecifier): string {
	const imported = specifier.imported

	return imported.type === 'Identifier' ? imported.name : imported.value
}

function unwrapSyntax(node: ESTree.Expression): ESTree.Expression {
	let current = node

	while (
		current.type === 'TSAsExpression' ||
		current.type === 'TSSatisfiesExpression' ||
		current.type === 'TSNonNullExpression' ||
		current.type === 'TSTypeAssertion' ||
		current.type === 'ChainExpression'
	)
		current = current.expression

	return current
}

function isCreateServerFnMember(node: ESTree.MemberExpression): boolean {
	if (!node.computed)
		return node.property.type === 'Identifier' && node.property.name === CREATE_SERVER_FN

	return node.property.type === 'Literal' && node.property.value === CREATE_SERVER_FN
}

/**
 * Server functions must be declared with one of the shared builders from
 * `src/server-fns/_create-server-fn.ts`. Only that module may import or call
 * `createServerFn` directly, so a new server function cannot bypass the guard
 * middleware by using the raw TanStack factory.
 *
 * This is deliberately a shallow import/use guard, not a chain tracer: the
 * builders are the contract, and the compiler still handles their handler
 * transforms.
 */
export const serverFnBuildersRule = defineRule({
	meta: {
		type: 'problem',
		docs: {
			description:
				'Require server functions to use the shared builders instead of calling createServerFn directly.',
		},
		messages: {
			serverFnBuilder:
				'Use one of the server-fn builders from `src/server-fns/_create-server-fn.ts` (`createAuthenticatedServerFn`, `createAnonServerFn`, `createAnonRegisteredServerFn`, or `createPublicServerFn`). Only that module may import or call `createServerFn` directly.',
		},
	},
	create(context) {
		if (isBuilderModule(context.filename)) return {}

		function report(node: ESTree.Node) {
			context.report({node, messageId: 'serverFnBuilder'})
		}

		return {
			ImportDeclaration(node) {
				if (isTypeOnlyImport(node)) return

				const source: string = node.source.value

				for (const specifier of node.specifiers) {
					if (
						specifier.type === 'ImportSpecifier' &&
						importedName(specifier) === CREATE_SERVER_FN
					) {
						report(node)

						return
					}

					if (specifier.type === 'ImportNamespaceSpecifier' && START_SOURCES.has(source)) {
						report(node)

						return
					}
				}
			},
			ExportNamedDeclaration(node) {
				if (node.exportKind === 'type') return

				for (const specifier of node.specifiers) {
					const local = specifier.local
					const exported = specifier.exported

					if (
						(local.type === 'Identifier' && local.name === CREATE_SERVER_FN) ||
						(exported.type === 'Identifier' && exported.name === CREATE_SERVER_FN)
					)
						report(node)
				}
			},
			ExportAllDeclaration(node) {
				if (node.exportKind === 'type') return

				if (START_SOURCES.has(node.source.value)) report(node)
			},
			ImportExpression(node) {
				if (node.source.type === 'Literal' && START_SOURCES.has(String(node.source.value)))
					report(node)
			},
			CallExpression(node) {
				const callee = unwrapSyntax(node.callee)

				if (
					(callee.type === 'Identifier' && callee.name === CREATE_SERVER_FN) ||
					(callee.type === 'MemberExpression' && isCreateServerFnMember(callee))
				)
					report(node)
			},
		}
	},
})
