import {defineRule} from '@oxlint/plugins'
import type {ESTree, Scope, SourceCode, Variable} from '@oxlint/plugins'

/** Resolve an identifier reference to the nearest lexical variable, if any. */
function resolveVariable(
	sourceCode: SourceCode,
	identifier: ESTree.Node & {name: string},
): Variable | null {
	let scope: Scope | null = sourceCode.getScope(identifier)

	while (scope) {
		const variable = scope.set.get(identifier.name)

		if (variable) return variable
		scope = scope.upper
	}

	return null
}

function isModelConstsFile(filename: string): boolean {
	return /(?:^|\/)models\/[^/]+\/(?:.*\/)?consts\.ts$/u.test(filename.replaceAll('\\', '/'))
}

/** True when every specifier is an inline `type` import (erased at compile, so no runtime dependency). */
function isTypeOnlyImport(node: ESTree.ImportDeclaration): boolean {
	if (node.importKind === 'type') return true

	return (
		node.specifiers.length > 0 &&
		node.specifiers.every((s) => s.type === 'ImportSpecifier' && s.importKind === 'type')
	)
}

/**
 * Model `consts.ts` is a dependency-free value module: any layer may import it,
 * including client components, email templates, and docs (wunshot skill). A
 * value that needs a runtime import is not a constant; compute it where the
 * import is needed. Type-only imports are erased and stay allowed.
 *
 * Re-exports are rejected separately by `wunshot/no-reexport`.
 * CommonJS loading is matched only for the unresolved global `require()` call
 * (including configured/env globals with no local definition); aliases, member
 * access, and computed forms remain out of scope.
 */
export const noConstsImportsRule = defineRule({
	meta: {
		type: 'problem',
		docs: {
			description:
				'Disallow runtime imports in model consts.ts; the file is a dependency-free value module.',
		},
		messages: {
			constsImport:
				'Model `consts.ts` must stay dependency-free. A value that needs a runtime import is not a constant; compute it where the import is needed. Type-only imports are allowed.',
		},
	},
	create(context) {
		if (!isModelConstsFile(context.filename)) return {}

		return {
			ImportDeclaration(node) {
				if (isTypeOnlyImport(node)) return
				context.report({node: node.source, messageId: 'constsImport'})
			},
			ImportExpression(node) {
				context.report({node: node.source, messageId: 'constsImport'})
			},
			CallExpression(node) {
				// CommonJS `require()` is a runtime import too — but only the
				// unresolved global one; a locally declared `require` is not it.
				const callee = node.callee

				if (callee.type !== 'Identifier' || callee.name !== 'require') return

				const variable = resolveVariable(context.sourceCode, callee)

				if (variable === null || variable.defs.length === 0)
					context.report({node, messageId: 'constsImport'})
			},
		}
	},
})
