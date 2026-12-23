import {recommended as effectRecommended} from '@effect/tsgo/oxlint-presets'
import {defineConfig} from 'oxlint'
import {
	REACT_COMPILER_RULES,
	RECOMMENDED_RULES,
	TANSTACK_QUERY_RULES,
	TANSTACK_START_RULES,
} from 'oxlint-plugin-react-doctor'

const reactDoctorRules: Record<string, 'error' | 'warn' | 'off'> = {}

for (const set of [
	RECOMMENDED_RULES,
	TANSTACK_QUERY_RULES,
	TANSTACK_START_RULES,
	REACT_COMPILER_RULES,
]) {
	for (const [key, severity] of Object.entries(set)) reactDoctorRules[key] = severity
}

const config = defineConfig({
	extends: [effectRecommended],
	ignorePatterns: ['*.gen.ts', 'tools/linters/anti-slop/**', 'src/components/ui/**'],
	options: {
		typeAware: true,
		typeCheck: true,
	},
	plugins: ['eslint', 'typescript', 'unicorn', 'oxc', 'import'],
	jsPlugins: [
		{name: 'anti-slop', specifier: './tools/linters/anti-slop/index.ts'},
		{name: 'anti-slop-effect', specifier: './tools/linters/anti-slop/effect/index.ts'},
		{name: 'wunshot', specifier: './tools/linters/wunshot/index.ts'},
		{name: 'wunstart', specifier: './tools/linters/wunstart/index.ts'},
	],
	settings: {
		'react-doctor': {
			capabilities: ['react-compiler'],
		},
	},
	categories: {
		correctness: 'error',
		suspicious: 'warn',
		pedantic: 'allow',
		perf: 'error',
		style: 'allow',
		restriction: 'allow',
		nursery: 'warn',
	},
	rules: {
		'eslint/no-underscore-dangle': 'off', // used to mark "internal"
		'typescript/consistent-return': 'off', // handled by noImplicitReturns in tsconfig
		'typescript/no-unsafe-type-assertion': 'off', // too many false positives to be useful as a rule
		'typescript/no-unnecessary-type-assertion': 'off', // too many false positives to be useful as a rule
		'import/extensions': ['error', 'ignorePackages'],
		'oxc/no-accumulating-spread': 'error',
		'anti-slop/no-array-filter-map': 'error',
		'anti-slop/no-reduce-accumulator-copy': 'error',
		'anti-slop/no-chained-type-assertions': 'error',
		'anti-slop/no-conditional-empty-object-spread': 'error',
		'anti-slop/no-known-value-widening': 'error',
		'anti-slop/no-module-mocking': 'error',
		'anti-slop/no-object-parameters': 'error',
		'anti-slop/no-reflect-apply': 'error',
		'anti-slop/no-reflect-get': 'error',
		'anti-slop/no-runtime-typeof': 'error',
		'anti-slop/no-shape-in-symbol-names': 'error',
		'anti-slop/no-unknown-parameters': 'error',
		'anti-slop/no-unknown-returns': 'error',
		'anti-slop/no-unknown-type-aliases': 'error',
		'anti-slop/no-unsafe-dictionary-type': 'error',
		'anti-slop/no-widen-then-assert': 'error',
		'anti-slop/require-readable-spacing': 'error',
		'anti-slop/require-safety-comment-for-type-assertion': 'error',
		'anti-slop-effect/no-manual-effect-error-tag': 'error',
		'anti-slop-effect/no-manual-tag-comparison': 'error',
		'anti-slop-effect/no-manual-tagged-construction': 'error',
		'anti-slop-effect/no-service-constructor-imports': 'error',
		'anti-slop-effect/prefer-effect-match': 'error',
		'wunshot/no-pgtable-direct': 'error',
		'wunshot/no-zod-valibot': 'error',
		'wunshot/no-failed-credential-in-denial': 'error',
		'wunshot/no-catch-archive-count-mismatch-in-tx': 'error',
		'wunshot/no-consts-imports': 'error',
		'wunshot/no-raw-sql-outside-helper': 'error',
		'wunstart/no-static-workers-import-in-middleware': 'error',
		'wunstart/no-single-session-revoke': 'error',
		'wunstart/email-layer-allowlist': 'error',
		'wunstart/server-fn-builders': 'error',
	},
	overrides: [
		/// REACT ///
		{
			files: [
				'src/components/**/*.{ts,tsx}',
				'src/contexts/**/*.{ts,tsx}',
				'src/hooks/**/*.{ts,tsx}',
				'src/integrations/**/*.{ts,tsx}',
				'src/routes/**/*.{ts,tsx}',
				'src/*.tsx',
			],
			excludeFiles: ['src/components/ui/**'],
			env: {browser: true},
			plugins: ['react', 'jsx-a11y'],
			jsPlugins: [
				{name: 'react-doctor', specifier: 'oxlint-plugin-react-doctor'},
				{name: 'react-hooks-js', specifier: 'eslint-plugin-react-hooks'},
				{name: 'tanstack-query', specifier: '@tanstack/eslint-plugin-query'},
			],
			rules: {
				// Built-in plugin rules
				'react/react-in-jsx-scope': 'off',
				'react/no-object-type-as-default-prop': 'off',
				'react/jsx-no-constructed-context-values': 'off',
				// TanstackQuery rules
				'tanstack-query/exhaustive-deps': [
					'error',
					{allowlist: {variables: ['serverFn', 'schema']}},
				],
				'tanstack-query/no-rest-destructuring': 'warn',
				'tanstack-query/stable-query-client': 'error',
				'tanstack-query/no-unstable-deps': 'error',
				'tanstack-query/infinite-query-property-order': 'error',
				'tanstack-query/no-void-query-fn': 'error',
				'tanstack-query/mutation-property-order': 'error',
				'tanstack-query/prefer-query-options': 'warn',
				// React Doctor rules (computed from the installed plugin)
				...reactDoctorRules,
			},
		},

		/// ROUTE MODULES, CONTEXTS, INTEGRATIONS ///
		// TanStack route modules export only `Route` with local components, and
		// contexts/integrations colocate hook/data exports by design, so
		// only-export-components can't apply to them. Component files under
		// `-components/` are excluded here and keep the rule.
		{
			files: ['src/routes/**/*.tsx', 'src/contexts/**/*.tsx', 'src/integrations/**/*.tsx'],
			excludeFiles: ['src/routes/**/-components/**'],
			rules: {
				'react-doctor/only-export-components': 'off',
			},
		},

		/// EMAIL ///
		{
			files: ['src/email/templates/**/*.tsx'],
			plugins: ['react'],
			jsPlugins: [{name: 'react-doctor', specifier: 'oxlint-plugin-react-doctor'}],
			rules: {
				'react/react-in-jsx-scope': 'off', // Tanstack Start & vite handle this automatically
				'react/no-object-type-as-default-prop': 'off', // React Compiler handles prop stability
			},
		},

		/// DB ///
		{
			files: ['src/db/**.*.ts'],
			jsPlugins: [{name: 'drizzle', specifier: 'eslint-plugin-drizzle'}],
			rules: {
				'drizzle/enforce-delete-with-where': 'error',
				'drizzle/enforce-update-with-where': 'error',
			},
		},

		/// DB MODULES ///
		{
			files: ['src/db/ops/**/*.ts', 'src/db/models/**/*.ts'],
			rules: {
				'wunshot/no-reexport': 'error',
			},
		},

		/// SERVER ///
		{
			files: [
				'src/db/**/*.ts',
				'src/durable-objects/**/*.ts',
				'src/email/*.ts',
				'src/email/transports/**/*.ts',
				'src/middleware/**/*.ts',
				'src/server-fns/**/*.ts',
			],
			env: {node: true},
		},

		/// DEPLOYMENT ///
		{
			files: ['alchemy.run.ts', 'src/infra/**/*.ts'],
			env: {node: true},
		},

		/// ROOT CONFIG ///
		{
			files: ['*.config.ts'],
			env: {node: true},
		},

		/// SCRIPTS ///
		{
			files: ['src/scripts/**/*.ts', 'tools/**/*.ts'],
			env: {node: true},
			rules: {
				'eslint/no-console': 'off', // CLI scripts need console output and process.exit
			},
		},

		/// ISOMORPHIC ///
		{
			files: ['src/isomorphic/**/*.ts'],
			env: {es2022: true},
			globals: {
				TextEncoder: 'readonly',
			},
		},

		/// STATIC IMAGES ///
		{
			files: ['src/lib/static-images.ts'],
			globals: {
				URLSearchParams: 'readonly',
			},
		},

		/// TOKEN SECRETS ///
		{
			files: ['src/lib/token-secrets.ts'],
			globals: {
				TextEncoder: 'readonly',
			},
		},

		/// CLIENT ERROR COPY ///
		{
			files: ['src/lib/user-facing-error.ts'],
			globals: {
				console: 'readonly',
			},
		},
	],
})

export default config
