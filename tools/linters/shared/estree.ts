import type {ESTree, Scope, SourceCode, Variable} from '@oxlint/plugins'

/** Resolve an identifier to the nearest binding, walking lexical scopes outward. */
export function resolveVariable(
	sourceCode: SourceCode,
	identifier: ESTree.IdentifierReference,
): Variable | null {
	let scope: Scope | null = sourceCode.getScope(identifier)

	while (scope) {
		const variable = scope.set.get(identifier.name)

		if (variable) return variable
		scope = scope.upper
	}

	return null
}

/** The exported name of an import specifier (`a` in `import {a as b}`). */
export function importedName(specifier: ESTree.ImportSpecifier): string {
	const imported = specifier.imported

	return imported.type === 'Identifier' ? imported.name : imported.value
}

/** The value of a string literal or an expression-free template literal. */
export function staticStringValue(
	node: ESTree.Expression | ESTree.PrivateIdentifier,
): string | null {
	if (node.type === 'Literal') {
		const {value} = node

		if (String(value) !== value) return null

		return value
	}

	if (node.type === 'TemplateLiteral' && node.expressions.length === 0) {
		const quasi = node.quasis[0]

		return quasi?.value.cooked ?? quasi?.value.raw ?? null
	}

	return null
}

/**
 * The static property name of a member expression. Handles both dot access and
 * computed string/template literals; dynamic computed access returns null.
 */
export function staticMemberName(member: ESTree.MemberExpression): string | null {
	if (!member.computed) return member.property.type === 'Identifier' ? member.property.name : null

	return staticStringValue(member.property)
}
