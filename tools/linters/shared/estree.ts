import type {ESTree, Scope, SourceCode, Variable} from '@oxlint/plugins'

/** Resolve an identifier reference to the nearest lexical variable, if any. */
export function resolveVariable(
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

/** The imported name of an import specifier (`a` in `import {a as b}`). */
export function importedName(specifier: ESTree.ImportSpecifier): string {
	const imported = specifier.imported

	return imported.type === 'Identifier' ? imported.name : imported.value
}

/** Unwrap syntax-only expression wrappers (TS casts, non-null `!`, optional chains). */
export function unwrapSyntax(node: ESTree.Expression): ESTree.Expression {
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
