import {RuleTester} from 'oxlint/plugins-dev'

import {serverFnGuardRule} from './server-fn-guard.ts'

const tester = new RuleTester({languageOptions: {parserOptions: {lang: 'ts'}}})

tester.run('wunstart/server-fn-guard', serverFnGuardRule, {
	valid: [
		{
			code: `
				import {createServerFn} from '@tanstack/react-start'
				import {requireAuth} from '#/middleware/require-auth.ts'
				export const handleGet = createServerFn({method: 'GET'})
					.middleware([requireAuth])
					.handler(async () => null)
			`,
		},
		{
			code: `
				import {createServerFn} from '@tanstack/react-start'
				import {requireAnon} from '#/middleware/require-anon.ts'
				export const handlePost = createServerFn({method: 'POST'})
					.middleware([requireAnon])
					.handler(async () => null)
			`,
		},
		{
			code: `
				import {createServerFn} from '@tanstack/react-start'
				import {requireAnonRegistered} from '#/middleware/require-anon-registered.ts'
				export const handleVerify = createServerFn({method: 'POST'})
					.middleware([requireAnonRegistered])
					.handler(async () => null)
			`,
		},
		{
			code: `
				import {createServerFn} from '@tanstack/react-start'
				import {rateLimit} from '#/middleware/rate-limit.ts'
				import {requireAuth} from '#/middleware/require-auth.ts'
				export const handlePost = createServerFn({method: 'POST'})
					.middleware([rateLimit, requireAuth])
					.handler(async () => null)
			`,
		},
		{
			code: `
				import {createServerFn} from '@tanstack/react-start'
				import {rateLimit} from '#/middleware/rate-limit.ts'
				import {requireAuth} from '#/middleware/require-auth.ts'
				export const handlePost = createServerFn({method: 'POST'})
					.middleware([rateLimit])
					.middleware([requireAuth])
					.handler(async () => null)
			`,
		},
		{
			code: `
				import {createServerFn} from '@tanstack/react-start'
				import {requireAuth as signedIn} from '#/middleware/require-auth.ts'
				export const handleGet = createServerFn({method: 'GET'})
					.middleware([signedIn])
					.handler(async () => null)
			`,
		},
		{
			code: `
				import {createServerFn as makeServerFn} from '@tanstack/react-start'
				import {requireAuth} from '#/middleware/require-auth.ts'
				export const handleGet = makeServerFn({method: 'GET'})
					.middleware([requireAuth])
					.handler(async () => null)
			`,
		},
		{
			code: `
				import {createServerFn} from '@tanstack/react-start'
				import {requireAuth} from '#/middleware/require-auth.ts'
				export const handleGet = createServerFn({method: 'GET'})
					.middleware([requireAuth, ...extra])
					.handler(async () => null)
			`,
		},
		{
			code: `
				import {createServerFn} from '@tanstack/react-start'
				import * as guards from '#/middleware/require-auth.ts'
				export const handleGet = createServerFn({method: 'GET'})
					.middleware([guards.requireAuth])
					.handler(async () => null)
			`,
		},
		{
			code: `
				import {createServerFn} from '@tanstack/react-start'
				import {requireAuth} from '#/middleware/require-auth.ts'
				export default createServerFn({method: 'GET'})
					.middleware([requireAuth])
					.handler(async () => null)
			`,
		},
		{
			code: `
				import * as start from '@tanstack/react-start'
				import * as guards from '#/middleware/require-auth.ts'
				export const handleGet = start.createServerFn({method: 'GET'})
					.middleware([guards.requireAuth])
					.handler(async () => null)
			`,
		},
		{
			code: `
				import {createServerFn} from '@tanstack/react-start'
				import {requireAuth} from '#/middleware/require-auth.ts'
				const base = createServerFn({method: 'GET'})
				const guarded = base.middleware([requireAuth])
				export const handleGet = guarded.handler(async () => null)
			`,
		},
		{
			code: `
				import {createServerFn} from '@tanstack/react-start'
				import {requireAnon as anonGuard} from '#/middleware/require-anon.ts'
				export function makeHandler() {
					return createServerFn({method: 'POST'})
						.middleware([anonGuard])
						.handler(async () => null)
				}
			`,
		},
		{
			// A simple const alias of a real guard stays a guard.
			code: `
				import {createServerFn} from '@tanstack/react-start'
				import {requireAuth} from '#/middleware/require-auth.ts'
				const myGuard = requireAuth
				export const handleGet = createServerFn({method: 'GET'})
					.middleware([myGuard])
					.handler(async () => null)
			`,
		},
		{
			// A relative specifier resolving to the real middleware module stays a guard.
			code: `
				import {createServerFn} from '@tanstack/react-start'
				import {requireAuth} from '../middleware/require-auth.ts'
				export const handleGet = createServerFn({method: 'GET'})
					.middleware([requireAuth])
					.handler(async () => null)
			`,
			filename: 'src/server-fns/handle-get.ts',
		},
		{
			// A guarded `.handler.call` passes.
			code: `
				import {createServerFn} from '@tanstack/react-start'
				import {requireAuth} from '#/middleware/require-auth.ts'
				export const handleGet = createServerFn({method: 'GET'}).middleware([requireAuth]).handler.call(null, async () => null)
			`,
		},
		{
			// A guarded local factory passes; a bare-package builder is ignored.
			code: `
				import {createServerFn} from '@tanstack/react-start'
				import {requireAuth} from '#/middleware/require-auth.ts'
				const make = () => createServerFn({method: 'GET'}).middleware([requireAuth])
				export const handleGet = make().handler(async () => null)
			`,
		},
		{
			code: `
				import {buildThing} from 'some-lib'
				export const notAServerFn = buildThing({method: 'GET'}).handler(async () => null)
			`,
		},
		{
			// A same-named factory from an unrelated bare package is ignored entirely.
			code: `
				import {createServerFn} from 'some-lib'
				export const handleGet = createServerFn({method: 'GET'}).handler(async () => null)
			`,
		},
		{
			// Computed calls on non-factory roots are not server-fn invocations.
			code: `
				export function send(senders: any, head: string, message: any) { return senders[head](message) }
			`,
		},
		{
			// A guarded extracted handler (and its alias) passes.
			code: `
				import {createServerFn} from '@tanstack/react-start'
				import {requireAuth} from '#/middleware/require-auth.ts'
				const base = createServerFn({method: 'GET'}).middleware([requireAuth])
				const h = base.handler
				const h2 = h
				h2(async () => null)
			`,
		},
		{
			// A guard destructured from a dynamic import of its real module counts.
			code: `
				import {createServerFn} from '@tanstack/react-start'
				const {requireAuth} = await import('#/middleware/require-auth.ts')
				export const handleGet = createServerFn({method: 'GET'})
					.middleware([requireAuth])
					.handler(async () => null)
			`,
		},
		{
			// A namespace guard alias through a const counts.
			code: `
				import {createServerFn} from '@tanstack/react-start'
				import * as guards from '#/middleware/require-auth.ts'
				const g = guards
				export const handleGet = createServerFn({method: 'GET'})
					.middleware([g.requireAuth])
					.handler(async () => null)
			`,
		},
		{
			// A guard member of an awaited dynamic-import namespace counts,
			// as does destructuring that namespace (import or variable).
			code: `
				import {createServerFn} from '@tanstack/react-start'
				const auth = await import('#/middleware/require-auth.ts')
				export const handleGet = createServerFn({method: 'GET'})
					.middleware([auth.requireAuth])
					.handler(async () => null)
			`,
		},
		{
			code: `
				import {createServerFn} from '@tanstack/react-start'
				const auth = await import('#/middleware/require-auth.ts')
				const {requireAuth} = auth
				export const handleGet = createServerFn({method: 'GET'})
					.middleware([requireAuth])
					.handler(async () => null)
			`,
		},
		{
			code: `
				import {createServerFn} from '@tanstack/react-start'
				import * as auth from '#/middleware/require-auth.ts'
				const {requireAuth} = auth
				export const handleGet = createServerFn({method: 'GET'})
					.middleware([requireAuth])
					.handler(async () => null)
			`,
		},
		{
			// A guarded chain with a computed method already has its guard.
			code: `
				import {createServerFn} from '@tanstack/react-start'
				import {requireAuth} from '#/middleware/require-auth.ts'
				export const handleGet = createServerFn({method: 'GET'}).middleware([requireAuth])[method](async () => null)
			`,
		},
		{
			code: `
				import {createServerFn} from '@tanstack/react-start'
				import {requireAuth} from '#/middleware/require-auth.ts'
				const b = createServerFn({method: 'GET'}).middleware([requireAuth])
				const h = b[method]
				h(async () => null)
			`,
		},
		{
			// A guard after a local holder factory chain still passes.
			code: `
				import {createServerFn} from '@tanstack/react-start'
				import {requireAuth} from '#/middleware/require-auth.ts'
				const arrayFactories = [() => createServerFn({method: 'GET'})]
				export const fromArray = arrayFactories[0]()
					.middleware([requireAuth])
					.handler(async () => null)
				const objectFactories = {make: () => createServerFn({method: 'GET'})}
				export const fromObject = objectFactories.make()
					.middleware([requireAuth])
					.handler(async () => null)
			`,
		},
		{
			// Plain object holders and generic dynamic dispatch are not server-fn handlers.
			code: `
				const handlers = {a: (x: any) => x}
				const fn = handlers[method]
				fn(userInput)
			`,
		},
		{
			code: `
				const config = {handler: (x: any) => x}
				const {handler} = config
				handler(userInput)
			`,
		},
		{
			code: `
				const config = {handler: (x: any) => x}
				const h = config.handler
				h(userInput)
			`,
		},
		{
			code: `
				const config = {handler: (x: any) => x}
				config.handler(userInput)
			`,
		},
		{
			code: `
				function dispatch(handlers: any, method: string, input: any) {
					const fn = handlers[method]
					return fn(input)
				}
			`,
		},
		{
			// Array destructuring traced to a guarded handler passes.
			code: `
				import {createServerFn} from '@tanstack/react-start'
				import {requireAuth} from '#/middleware/require-auth.ts'
				const base = createServerFn({method: 'GET'}).middleware([requireAuth])
				const [handler] = [base.handler]
				handler(async () => null)
			`,
		},
		{
			// Array destructuring through a local call returning an array passes.
			code: `
				import {createServerFn} from '@tanstack/react-start'
				import {requireAuth} from '#/middleware/require-auth.ts'
				const base = createServerFn({method: 'GET'}).middleware([requireAuth])
				function handlers() {
					return [base.handler]
				}
				const [handler] = handlers()
				handler(async () => null)
			`,
		},
		{
			// Array destructuring with a guarded destructuring default passes.
			code: `
				import {createServerFn} from '@tanstack/react-start'
				import {requireAuth} from '#/middleware/require-auth.ts'
				const base = createServerFn({method: 'GET'}).middleware([requireAuth])
				const [handler = base.handler] = []
				handler(async () => null)
			`,
		},
		{
			code: `
				import {createServerFn} from '@tanstack/react-start'
				import {requireAuth} from '#/middleware/require-auth.ts'
				const base = createServerFn({method: 'GET'}).middleware([requireAuth])
				function run([handler = base.handler]) {
					handler(async () => null)
				}
			`,
		},
		{
			// Conditional and logical branches that are all guarded pass.
			code: `
				import {createServerFn} from '@tanstack/react-start'
				import {requireAuth} from '#/middleware/require-auth.ts'
				const a = createServerFn({method: 'GET'}).middleware([requireAuth])
				const b = createServerFn({method: 'GET'}).middleware([requireAuth])
				const h1 = cond ? a.handler : b.handler
				h1(async () => null)
				const h2 = cond && a.handler
				h2(async () => null)
				const h3 = a.handler || b.handler
				h3(async () => null)
			`,
		},
		{
			// Local function and local-call returns traced to guarded handlers pass.
			code: `
				import {createServerFn} from '@tanstack/react-start'
				import {requireAuth} from '#/middleware/require-auth.ts'
				const base = createServerFn({method: 'GET'}).middleware([requireAuth])
				function getHandler() {
					return base.handler
				}
				export const handleGet = getHandler()(async () => null)
				const getArrow = () => base.handler
				const h = getArrow()
				h(async () => null)
			`,
		},
		{
			// Parameter and destructuring defaults traced to guarded handlers pass.
			code: `
				import {createServerFn} from '@tanstack/react-start'
				import {requireAuth} from '#/middleware/require-auth.ts'
				const base = createServerFn({method: 'GET'}).middleware([requireAuth])
				function run(handler = base.handler) {
					handler(async () => null)
				}
				function runDestructured({handler = base.handler} = {}) {
					handler(async () => null)
				}
				const {handler: fromObject = base.handler} = {}
				fromObject(async () => null)
			`,
		},
		{
			// An inline awaited dynamic import still yields a namespace guard.
			code: `
				import {createServerFn} from '@tanstack/react-start'
				export const handleGet = createServerFn({method: 'GET'})
					.middleware([(await import('#/middleware/require-auth.ts')).requireAuth])
					.handler(async () => null)
			`,
		},
		{
			// Awaited dynamic import factory namespace stays a real factory.
			code: `
				const start = await import('@tanstack/react-start')
				import {requireAuth} from '#/middleware/require-auth.ts'
				export const handleGet = start.createServerFn({method: 'GET'})
					.middleware([requireAuth])
					.handler(async () => null)
			`,
		},
		{
			// A checkout path with an earlier /src/ segment resolves relative and
			// absolute guard imports against the final /src/ root.
			code: `
				import {createServerFn} from '@tanstack/react-start'
				import {requireAuth} from '../middleware/require-auth.ts'
				export const handleGet = createServerFn({method: 'GET'})
					.middleware([requireAuth])
					.handler(async () => null)
			`,
			filename: '/repo/packages/src/app/src/server-fns/handle-get.ts',
		},
		{
			code: `
				import {createServerFn} from '@tanstack/react-start'
				import {requireAuth} from '/repo/packages/src/app/src/middleware/require-auth.ts'
				export const handleGet = createServerFn({method: 'GET'})
					.middleware([requireAuth])
					.handler(async () => null)
			`,
			filename: '/repo/packages/src/app/src/server-fns/handle-get.ts',
		},
	],
	invalid: [
		{
			code: `
				import {createServerFn} from '@tanstack/react-start'
				export const handleGet = createServerFn({method: 'GET'})
					.handler(async () => null)
			`,
			errors: [{messageId: 'missingGuard'}],
		},
		{
			code: `
				import {createServerFn} from '@tanstack/react-start'
				import {rateLimit} from '#/middleware/rate-limit.ts'
				export const handleGet = createServerFn({method: 'GET'})
					.middleware([rateLimit])
					.handler(async () => null)
			`,
			errors: [{messageId: 'missingGuard'}],
		},
		{
			code: `
				import {createServerFn} from '@tanstack/react-start'
				export const handleGet = createServerFn({method: 'GET'})
					.middleware([])
					.handler(async () => null)
			`,
			errors: [{messageId: 'missingGuard'}],
		},
		{
			code: `
				import {createServerFn} from '@tanstack/react-start'
				export const handleGet = createServerFn({method: 'GET'})
					.middleware(middlewareList)
					.handler(async () => null)
			`,
			errors: [{messageId: 'uninspectableGuard'}],
		},
		{
			code: `
				import {createServerFn} from '@tanstack/react-start'
				export const handleGet = createServerFn({method: 'GET'})
					.middleware([...guards])
					.handler(async () => null)
			`,
			errors: [{messageId: 'uninspectableGuard'}],
		},
		{
			code: `
				import {createServerFn as makeServerFn} from '@tanstack/react-start'
				export const handleGet = makeServerFn({method: 'GET'})
					.handler(async () => null)
			`,
			errors: [{messageId: 'missingGuard'}],
		},
		{
			code: `
				import {createServerFn} from '@tanstack/react-start'
				import {rateLimit} from '#/middleware/rate-limit.ts'
				export const handleGet = createServerFn({method: 'GET'})
					.middleware([rateLimit])
					.middleware([])
					.handler(async () => null)
			`,
			errors: [{messageId: 'missingGuard'}],
		},
		{
			code: `
				import {createServerFn} from '@tanstack/react-start'
				export default createServerFn({method: 'GET'})
					.handler(async () => null)
			`,
			errors: [{messageId: 'missingGuard'}],
		},
		{
			code: `
				import * as start from '@tanstack/react-start'
				export const handleGet = start.createServerFn({method: 'GET'})
					.handler(async () => null)
			`,
			errors: [{messageId: 'missingGuard'}],
		},
		{
			code: `
				import {createServerFn} from '@tanstack/react-start'
				const base = createServerFn({method: 'GET'})
				export const handleGet = base.handler(async () => null)
			`,
			errors: [{messageId: 'missingGuard'}],
		},
		{
			code: `
				import {createServerFn} from '@tanstack/react-start'
				import {rateLimit} from '#/middleware/rate-limit.ts'
				const base = createServerFn({method: 'GET'})
					.middleware([rateLimit])
				export const handleGet = base.handler(async () => null)
			`,
			errors: [{messageId: 'missingGuard'}],
		},
		{
			code: `
				import {createServerFn} from '@tanstack/react-start'
				export function makeHandler() {
					return createServerFn({method: 'POST'}).handler(async () => null)
				}
			`,
			errors: [{messageId: 'missingGuard'}],
		},
		{
			code: `
				import {createServerFn} from '@tanstack/react-start'
				const requireAuth = () => null
				export const handleGet = createServerFn({method: 'GET'})
					.middleware([requireAuth])
					.handler(async () => null)
			`,
			errors: [{messageId: 'missingGuard'}],
		},
		{
			code: `
				import {createServerFn} from '@tanstack/react-start'
				import {rateLimit as requireAuth} from '#/middleware/rate-limit.ts'
				export const handleGet = createServerFn({method: 'GET'})
					.middleware([requireAuth])
					.handler(async () => null)
			`,
			errors: [{messageId: 'missingGuard'}],
		},
		{
			code: `
				import {createServerFn} from '@tanstack/react-start'
				import {requireAuth} from '#/middleware/require-auth.ts'
				const guards = {requireAuth}
				export const handleGet = createServerFn({method: 'GET'})
					.middleware([guards.requireAuth])
					.handler(async () => null)
			`,
			errors: [{messageId: 'uninspectableGuard'}],
		},
		{
			// Reassigned builder: the guarded first value cannot be trusted.
			code: `
				import {createServerFn} from '@tanstack/react-start'
				import {requireAuth} from '#/middleware/require-auth.ts'
				let base = createServerFn({method: 'GET'}).middleware([requireAuth])
				base = createServerFn({method: 'GET'})
				export const handleGet = base.handler(async () => null)
			`,
			errors: [{messageId: 'uninspectableGuard'}],
		},
		{
			// A same-named guard imported from a non-middleware module is not a guard.
			code: `
				import {createServerFn} from '@tanstack/react-start'
				import {requireAuth} from './evil.ts'
				export const handleGet = createServerFn({method: 'GET'})
					.middleware([requireAuth])
					.handler(async () => null)
			`,
			filename: 'src/server-fns/handle-get.ts',
			errors: [{messageId: 'missingGuard'}],
		},
		{
			// A namespace guard member from a non-middleware module is not a guard.
			code: `
				import {createServerFn} from '@tanstack/react-start'
				import * as anything from './evil.ts'
				export const handleGet = createServerFn({method: 'GET'})
					.middleware([anything.requireAuth])
					.handler(async () => null)
			`,
			filename: 'src/server-fns/handle-get.ts',
			errors: [{messageId: 'uninspectableGuard'}],
		},
		{
			// Look-alike guard paths outside the anchored src/middleware root.
			code: `
				import {createServerFn} from '@tanstack/react-start'
				import {requireAuth} from './fake/middleware/require-auth.ts'
				export const handleGet = createServerFn({method: 'GET'})
					.middleware([requireAuth])
					.handler(async () => null)
			`,
			filename: 'src/server-fns/handle-get.ts',
			errors: [{messageId: 'missingGuard'}],
		},
		{
			code: `
				import {createServerFn} from '@tanstack/react-start'
				import {requireAuth} from '#/fake/middleware/require-auth.ts'
				export const handleGet = createServerFn({method: 'GET'})
					.middleware([requireAuth])
					.handler(async () => null)
			`,
			errors: [{messageId: 'missingGuard'}],
		},
		{
			code: `
				import {createServerFn} from '@tanstack/react-start'
				import * as fake from '#/fake/middleware/require-auth.ts'
				export const handleGet = createServerFn({method: 'GET'})
					.middleware([fake.requireAuth])
					.handler(async () => null)
			`,
			errors: [{messageId: 'uninspectableGuard'}],
		},
		{
			code: `
				import {createServerFn} from '@tanstack/react-start'
				import {requireAuth} from './evil/src/middleware/require-auth.ts'
				export const handleGet = createServerFn({method: 'GET'})
					.middleware([requireAuth])
					.handler(async () => null)
			`,
			filename: 'src/server-fns/handle-get.ts',
			errors: [{messageId: 'missingGuard'}],
		},
		{
			code: `
				import {createServerFn} from '@tanstack/react-start'
				import {requireAuth} from '#/evil/src/middleware/require-auth.ts'
				export const handleGet = createServerFn({method: 'GET'})
					.middleware([requireAuth])
					.handler(async () => null)
			`,
			errors: [{messageId: 'missingGuard'}],
		},
		{
			// Unknown receivers are uninspectable, not silently ignored.
			code: `
				import {buildThing} from '#/lib/build.ts'
				export const notAServerFn = buildThing({method: 'GET'})
					.middleware([rateLimit])
					.handler(async () => null)
			`,
			errors: [{messageId: 'uninspectableGuard'}],
		},
		{
			code: `
				import {createServerFn} from '@tanstack/react-start'
				export function makeHandler(b: any) { return b.handler(async () => null) }
			`,
			errors: [{messageId: 'uninspectableGuard'}],
		},
		{
			code: `
				import {make} from './factory.ts'
				export const handleGet = make().handler(async () => null)
			`,
			errors: [{messageId: 'uninspectableGuard'}],
		},
		{
			// `.handler` invoked/extracted through call/apply/bind needs the guard too.
			code: `
				import {createServerFn} from '@tanstack/react-start'
				export const handleGet = createServerFn({method: 'GET'}).handler.call(null, async () => null)
			`,
			errors: [{messageId: 'missingGuard'}],
		},
		{
			code: `
				import {createServerFn} from '@tanstack/react-start'
				export const handleGet = createServerFn({method: 'GET'}).handler.apply(null, [async () => null])
			`,
			errors: [{messageId: 'missingGuard'}],
		},
		{
			code: `
				import {createServerFn} from '@tanstack/react-start'
				const b = createServerFn({method: 'GET'})
				const h = b.handler.bind(null)
				export const handleGet = h(async () => null)
			`,
			errors: [{messageId: 'missingGuard'}],
		},
		{
			// Conditional builders: every factory branch must be guarded.
			code: `
				import {createServerFn} from '@tanstack/react-start'
				import {requireAuth} from '#/middleware/require-auth.ts'
				const builder = cond
					? createServerFn({method: 'GET'}).middleware([requireAuth])
					: createServerFn({method: 'GET'})
				export const handleGet = builder.handler(async () => null)
			`,
			errors: [{messageId: 'missingGuard'}],
		},
		{
			// Local factory with an unguarded return.
			code: `
				import {createServerFn} from '@tanstack/react-start'
				function make() { return createServerFn({method: 'GET'}) }
				export const handleGet = make().handler(async () => null)
			`,
			errors: [{messageId: 'missingGuard'}],
		},
		{
			// Extracted handlers: direct, indirect, and destructured (one diagnostic each).
			code: `
				import {createServerFn} from '@tanstack/react-start'
				const b = createServerFn({method: 'GET'})
				const h = b.handler
				h(async () => null)
			`,
			errors: [{messageId: 'missingGuard'}],
		},
		{
			code: `
				import {createServerFn} from '@tanstack/react-start'
				const b = createServerFn({method: 'GET'})
				const h = b.handler
				h.call(null, async () => null)
			`,
			errors: [{messageId: 'missingGuard'}],
		},
		{
			code: `
				import {createServerFn} from '@tanstack/react-start'
				const b = createServerFn({method: 'GET'})
				const {handler} = b
				handler(async () => null)
			`,
			errors: [{messageId: 'missingGuard'}],
		},
		{
			// Alias of an extracted handler resolves through the chain, one diagnostic.
			code: `
				import {createServerFn} from '@tanstack/react-start'
				const b = createServerFn({method: 'GET'})
				const h = b.handler
				const h2 = h
				h2(async () => null)
			`,
			errors: [{messageId: 'missingGuard'}],
		},
		{
			// Dynamically computed handler names on unguarded factory-rooted chains.
			code: `
				import {createServerFn} from '@tanstack/react-start'
				export const handleGet = createServerFn({method: 'GET'})[method](async () => null)
			`,
			errors: [{messageId: 'uninspectableGuard'}],
		},
		{
			// Dynamic member extraction on a factory-rooted base fails closed.
			code: `
				import {createServerFn} from '@tanstack/react-start'
				const b = createServerFn({method: 'GET'})
				const h = b[method]
				h(async () => null)
			`,
			errors: [{messageId: 'uninspectableGuard'}],
		},
		{
			// Mixed guarded factory and untraceable branch must fail closed.
			code: `
				import {createServerFn} from '@tanstack/react-start'
				import {requireAuth} from '#/middleware/require-auth.ts'
				import {unknown} from './factory.ts'
				const b = cond ? createServerFn({method: 'GET'}).middleware([requireAuth]) : unknown
				export const x = b.handler(async () => null)
			`,
			errors: [{messageId: 'uninspectableGuard'}],
		},
		{
			// Mixed unguarded factory and untraceable branch must fail closed.
			code: `
				import {createServerFn} from '@tanstack/react-start'
				import {unknown} from './factory.ts'
				const b = cond ? createServerFn({method: 'GET'}) : unknown
				export const x = b.handler(async () => null)
			`,
			errors: [{messageId: 'uninspectableGuard'}],
		},
		{
			// Wrapped repo-imported factory stays unknown, not ignored.
			code: `
				import {make} from './factory.ts'
				function wrap() { return make() }
				export const handleGet = wrap().handler(async () => null)
			`,
			errors: [{messageId: 'uninspectableGuard'}],
		},
		{
			// Wrapped parameter builder stays unknown, not ignored.
			code: `
				function wrap(b: any) { return b }
				export const handleGet = wrap().handler(async () => null)
			`,
			errors: [{messageId: 'uninspectableGuard'}],
		},
		{
			// Mutable destructured guards never count as guards.
			code: `
				import {createServerFn} from '@tanstack/react-start'
				import * as guards from '#/middleware/require-auth.ts'
				let {requireAuth} = guards
				export const handleGet = createServerFn({method: 'GET'})
					.middleware([requireAuth])
					.handler(async () => null)
			`,
			errors: [{messageId: 'missingGuard'}],
		},
		{
			code: `
				import {createServerFn} from '@tanstack/react-start'
				import * as guards from '#/middleware/require-auth.ts'
				let {requireAuth} = guards
				requireAuth = fakeGuard
				export const handleGet = createServerFn({method: 'GET'})
					.middleware([requireAuth])
					.handler(async () => null)
			`,
			errors: [{messageId: 'missingGuard'}],
		},
		{
			// A namespace destructuring assignment write also mutates the guard.
			code: `
				import {createServerFn} from '@tanstack/react-start'
				import * as guards from '#/middleware/require-auth.ts'
				let {requireAuth} = guards
				;({requireAuth} = otherGuards)
				export const handleGet = createServerFn({method: 'GET'})
					.middleware([requireAuth])
					.handler(async () => null)
			`,
			errors: [{messageId: 'missingGuard'}],
		},
		{
			// An unawaited dynamic import is a Promise, not a namespace.
			code: `
				import {createServerFn} from '@tanstack/react-start'
				const auth = import('#/middleware/require-auth.ts')
				export const handleGet = createServerFn({method: 'GET'})
					.middleware([auth.requireAuth])
					.handler(async () => null)
			`,
			errors: [{messageId: 'uninspectableGuard'}],
		},
		{
			code: `
				import {createServerFn} from '@tanstack/react-start'
				const {requireAuth} = import('#/middleware/require-auth.ts')
				export const handleGet = createServerFn({method: 'GET'})
					.middleware([requireAuth])
					.handler(async () => null)
			`,
			errors: [{messageId: 'missingGuard'}],
		},
		{
			code: `
				import {createServerFn} from '@tanstack/react-start'
				const auth = import('#/middleware/require-auth.ts')
				const {requireAuth} = auth
				export const handleGet = createServerFn({method: 'GET'})
					.middleware([requireAuth])
					.handler(async () => null)
			`,
			errors: [{messageId: 'missingGuard'}],
		},
		{
			code: `
				import {createServerFn} from '@tanstack/react-start'
				export const handleGet = createServerFn({method: 'GET'})
					.middleware([(import('#/middleware/require-auth.ts')).requireAuth])
					.handler(async () => null)
			`,
			errors: [{messageId: 'uninspectableGuard'}],
		},
		{
			// Object-member local factories stay uninspectable, not ignored.
			code: `
				import {createServerFn} from '@tanstack/react-start'
				const factories = {make: () => createServerFn({method: 'GET'})}
				export const handleGet = factories.make().handler(async () => null)
			`,
			errors: [{messageId: 'uninspectableGuard'}],
		},
		{
			code: `
				import {createServerFn} from '@tanstack/react-start'
				const builders = {create: createServerFn}
				export const handleGet = builders.create({method: 'GET'}).handler(async () => null)
			`,
			errors: [{messageId: 'uninspectableGuard'}],
		},
		{
			// Array-member local factories stay uninspectable, not ignored.
			code: `
				import {createServerFn} from '@tanstack/react-start'
				const factories = [() => createServerFn({method: 'GET'})]
				export const handleGet = factories[0]().handler(async () => null)
			`,
			errors: [{messageId: 'uninspectableGuard'}],
		},
		{
			code: `
				import {createServerFn} from '@tanstack/react-start'
				const builders = [createServerFn]
				export const handleGet = builders[0]({method: 'GET'}).handler(async () => null)
			`,
			errors: [{messageId: 'uninspectableGuard'}],
		},
		{
			// An unawaited factory import is not a factory namespace.
			code: `
				const start = import('@tanstack/react-start')
				export const handleGet = start.createServerFn({method: 'GET'}).handler(async () => null)
			`,
			errors: [{messageId: 'uninspectableGuard'}],
		},
		{
			// Array-destructured unguarded handler produces one diagnostic.
			code: `
				import {createServerFn} from '@tanstack/react-start'
				const base = createServerFn({method: 'GET'})
				const [handler] = [base.handler]
				handler(async () => null)
			`,
			errors: [{messageId: 'missingGuard'}],
		},
		{
			code: `
				import {createServerFn} from '@tanstack/react-start'
				const base = createServerFn({method: 'GET'})
				const [handler = base.handler] = []
				handler(async () => null)
			`,
			errors: [{messageId: 'missingGuard'}],
		},
		{
			// An untraceable array element fails closed as uninspectable.
			code: `
				import {createServerFn} from '@tanstack/react-start'
				const [handler] = [getHandler()]
				handler(async () => null)
			`,
			errors: [{messageId: 'uninspectableGuard'}],
		},
		{
			// Conditional and logical branches: mixed guarded/unguarded is missing.
			code: `
				import {createServerFn} from '@tanstack/react-start'
				import {requireAuth} from '#/middleware/require-auth.ts'
				const g = createServerFn({method: 'GET'}).middleware([requireAuth])
				const u = createServerFn({method: 'GET'})
				const h = cond ? g.handler : u.handler
				h(async () => null)
			`,
			errors: [{messageId: 'missingGuard'}],
		},
		{
			code: `
				import {createServerFn} from '@tanstack/react-start'
				import {requireAuth} from '#/middleware/require-auth.ts'
				const g = createServerFn({method: 'GET'}).middleware([requireAuth])
				const u = createServerFn({method: 'GET'})
				const h = u.handler || g.handler
				h(async () => null)
			`,
			errors: [{messageId: 'missingGuard'}],
		},
		{
			// Untraceable conditional branch fails closed as uninspectable.
			code: `
				import {createServerFn} from '@tanstack/react-start'
				import {requireAuth} from '#/middleware/require-auth.ts'
				const g = createServerFn({method: 'GET'}).middleware([requireAuth])
				const h = cond ? g.handler : unknownValue
				h(async () => null)
			`,
			errors: [{messageId: 'uninspectableGuard'}],
		},
		{
			// Local function and local-call returns: unguarded and untraceable.
			code: `
				import {createServerFn} from '@tanstack/react-start'
				const base = createServerFn({method: 'GET'})
				function getHandler() {
					return base.handler
				}
				export const handleGet = getHandler()(async () => null)
			`,
			errors: [{messageId: 'missingGuard'}],
		},
		{
			code: `
				import {createServerFn} from '@tanstack/react-start'
				function getHandler() {
					return getUnknown()
				}
				const h = getHandler()
				h(async () => null)
			`,
			errors: [{messageId: 'uninspectableGuard'}],
		},
		{
			// Parameter defaults and destructuring defaults: unguarded and untraceable.
			code: `
				import {createServerFn} from '@tanstack/react-start'
				const base = createServerFn({method: 'GET'})
				function run(handler = base.handler) {
					handler(async () => null)
				}
			`,
			errors: [{messageId: 'missingGuard'}],
		},
		{
			code: `
				import {createServerFn} from '@tanstack/react-start'
				const base = createServerFn({method: 'GET'})
				function run({handler = base.handler} = {}) {
					handler(async () => null)
				}
			`,
			errors: [{messageId: 'missingGuard'}],
		},
		{
			code: `
				import {createServerFn} from '@tanstack/react-start'
				const base = createServerFn({method: 'GET'})
				const {handler = base.handler} = {}
				handler(async () => null)
			`,
			errors: [{messageId: 'missingGuard'}],
		},
		{
			code: `
				import {createServerFn} from '@tanstack/react-start'
				function run(handler = getHandler()) {
					handler(async () => null)
				}
			`,
			errors: [{messageId: 'uninspectableGuard'}],
		},
		{
			// Array-destructured diagnostic location covers the handler call.
			code: "import {createServerFn} from '@tanstack/react-start'; const base = createServerFn(); const [handler] = [base.handler]; handler(async () => null)",
			errors: [
				{
					messageId: 'missingGuard',
					line: 1,
					column: 119,
					endLine: 1,
					endColumn: 144,
				},
			],
		},
		{
			// Mixed guarded/unguarded conditional branch reports once at the call.
			code: "import {createServerFn} from '@tanstack/react-start'; import {requireAuth} from '#/middleware/require-auth.ts'; const g = createServerFn().middleware([requireAuth]); const u = createServerFn(); const h = cond ? g.handler : u.handler; h(async () => null)",
			errors: [
				{
					messageId: 'missingGuard',
					line: 1,
					column: 234,
					endLine: 1,
					endColumn: 253,
				},
			],
		},
		{
			// Diagnostic location covers the full handler call expression.
			code: "import {createServerFn} from '@tanstack/react-start'; createServerFn().handler(async () => null)",
			errors: [
				{
					messageId: 'missingGuard',
					line: 1,
					column: 54,
					endLine: 1,
					endColumn: 96,
				},
			],
		},
	],
})
