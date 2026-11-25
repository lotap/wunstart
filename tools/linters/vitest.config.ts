import {defineConfig} from 'vitest/config'

// Linter-only runner. Rule tests exercise oxlint, not the app bundle, so they
// run on a minimal config rather than the app's Vite pipeline.
export default defineConfig({
	test: {
		globals: true,
		include: ['tools/linters/**/*.test.ts'],
	},
})
