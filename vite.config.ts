import path from 'node:path'

import babel from '@rolldown/plugin-babel'
import tailwindcss from '@tailwindcss/vite'
import {devtools} from '@tanstack/devtools-vite'
import {tanstackStart} from '@tanstack/react-start/plugin/vite'
import react, {reactCompilerPreset} from '@vitejs/plugin-react'
import type {Plugin, PluginOption} from 'vite'
import {defineConfig, loadEnv} from 'vite'
import {imagetools} from 'vite-imagetools'
import svgr from 'vite-plugin-svgr'

import {
	STATIC_IMAGE_PLACEHOLDER_MIN_WIDTH,
	staticImageDirectives,
	staticImagePlaceholder,
	type StaticImageData,
} from './src/lib/static-images.ts'
import {parsePort} from './tools/helpers/dev-ports.ts'

/**
 * Production builds generate a second route tree without dev-only routes. The
 * committed tree stays dev-complete; the router import is redirected only for
 * production builds.
 */
const PRODUCTION_ROUTE_TREE = '../.tanstack/routeTree.prod.gen.ts'

const PRODUCTION_ROUTE_TREE_PATH = path.resolve(
	import.meta.dirname,
	'.tanstack/routeTree.prod.gen.ts',
)

const DEV_ROUTE_TREE_IMPORT = './routeTree.gen.ts'
const ROUTER_PATH = path.resolve(import.meta.dirname, 'src/router.tsx')

type ServeTarget = {agent: boolean; port: number}

/**
 * Port by role: agents read AGENT_DEV_PORT (branch-hashed or --fresh),
 * humans read DEV_PORT (fixed default). Both fail early on unset/garbage
 * instead of silently colliding on :3000.
 */
function serveTarget(): ServeTarget {
	const agent: boolean = process.env['DEV_ROLE'] === 'agent'
	const name: string = agent ? 'AGENT_DEV_PORT' : 'DEV_PORT'
	const raw: string | undefined = process.env[name]

	if (raw === undefined || raw === '') {
		throw new Error(
			`${name} is not set — run branch-env to claim this worktree's ports` +
				(agent ? ' (or start with agent-dev)' : ''),
		)
	}

	const port: number | null = parsePort(raw)

	if (port === null) {
		throw new Error(`${name}=${JSON.stringify(raw)} is not a valid port — re-run branch-env`)
	}

	return {agent, port}
}

/**
 * Redirect the router's dev route tree import to the production tree generated
 * without dev-only routes. Vite resolves this before the normal file lookup.
 */
function productionRouteTreePlugin(): Plugin {
	return {
		name: 'wunstart-production-route-tree',
		enforce: 'pre',
		resolveId(source, importer) {
			if (source === DEV_ROUTE_TREE_IMPORT && importer === ROUTER_PATH) {
				return PRODUCTION_ROUTE_TREE_PATH
			}

			return undefined
		},
	}
}

function createPlugins(excludeDevRoutes = false): Array<PluginOption> {
	return [
		devtools(),
		svgr(),
		tailwindcss(),
		imagetools({
			// Only marked imports reach sharp. The resolver validates the URL and maps
			// ?avifQuality to imagetools' quality; a broad include would also capture
			// Vite's ?url/?raw imports.
			include: /[?&]responsive$/,
			defaultDirectives: staticImageDirectives,
			// The standard img output plus a placeholder sampled from the smallest
			// variant. The placeholder is a CSS background value, so it costs no
			// request and paints with layout.
			extendOutputFormats: (builtins) => ({
				...builtins,
				static: () => async (images) => {
					const largest = images.reduce((a, b) => (b.info.width > a.info.width ? b : a))
					const smallest = images.reduce((a, b) => (b.info.width < a.info.width ? b : a))

					const data: StaticImageData = {
						src: largest.src,
						w: largest.info.width,
						h: largest.info.height,
					}

					if (images.length >= 2) {
						data.srcset = images.map((image) => `${image.src} ${image.info.width}w`).join(', ')
					}

					if (
						smallest.info.width >= STATIC_IMAGE_PLACEHOLDER_MIN_WIDTH &&
						!smallest.sharpMetadata.hasAlpha
					) {
						const pixels: Uint8Array = await smallest.image
							.clone()
							.resize(1, 2, {fit: 'fill'})
							.toColourspace('srgb')
							.raw()
							.toBuffer()

						data.placeholder = staticImagePlaceholder(pixels)
					}

					return data
				},
			}),
		}),
		tanstackStart(
			excludeDevRoutes
				? {
						router: {
							generatedRouteTree: PRODUCTION_ROUTE_TREE,
							routeFileIgnorePattern: '^_dev$',
						},
					}
				: undefined,
		),
		react(),
		babel({
			presets: [reactCompilerPreset()],
		}),
	]
}

function base(plugins: Array<PluginOption>, excludeDevRoutes = false) {
	return {
		resolve: {tsconfigPaths: true},
		assetsInclude: ['**/*.wasm'],
		envPrefix: ['VITE_', 'MAILPIT_URL'],
		plugins: excludeDevRoutes ? [productionRouteTreePlugin(), ...plugins] : plugins,
	}
}

const config = defineConfig(({command, mode}) => {
	const excludeDevRoutes = command === 'build' && mode !== 'development'

	if (command === 'build' && mode !== 'development') {
		const env = loadEnv(mode, import.meta.dirname, '')

		if (env['VITE_COOKIE_DOMAIN'] !== undefined && env['VITE_COOKIE_DOMAIN'] !== '') {
			throw new Error(
				'VITE_COOKIE_DOMAIN is set for a production build. Remove it: Vite inlines it into the Worker bundle and switches cookies to __Http- subdomain sharing. Subdomain cookies wait for the session-bound JWE.',
			)
		}
	}

	// The port only matters for the dev server and preview; builds ignore it.
	if (command !== 'serve') return base(createPlugins(excludeDevRoutes), excludeDevRoutes)

	const {port} = serveTarget()

	return {
		...base(createPlugins(excludeDevRoutes), excludeDevRoutes),
		server: {watch: {ignored: ['**/.tmp/**']}, port, strictPort: true},
		preview: {port, strictPort: true},
	}
})

export default config
