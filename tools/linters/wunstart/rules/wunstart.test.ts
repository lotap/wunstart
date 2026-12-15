import {RuleTester} from 'oxlint/plugins-dev'

import {emailLayerAllowlistRule} from './email-layer-allowlist.ts'
import {noSingleSessionRevokeRule} from './no-single-session-revoke.ts'
import {noStaticWorkersImportInMiddlewareRule} from './no-static-workers-import-in-middleware.ts'
import {serverFnGuardRule} from './server-fn-guard.ts'

const tester = new RuleTester({languageOptions: {parserOptions: {lang: 'ts'}}})

tester.run(
	'wunstart/no-static-workers-import-in-middleware',
	noStaticWorkersImportInMiddlewareRule,
	{
		valid: [
			{
				code: "import type {Env} from 'cloudflare:workers';",
				filename: 'src/middleware/verify-auth.ts',
			},
			{
				code: "import {env} from 'cloudflare:workers';",
				filename: 'src/server-fns/handle-sign-in.ts',
			},
			{
				code: "import {dbLayer} from '#/db/index.ts';",
				filename: 'src/middleware/verify-auth.ts',
			},
			{
				code: "import {signAnon} from '#/db/ops/auth/sign-anon.ts';",
				filename: 'src/middleware/verify-anon.ts',
			},
			{
				code: "import type {verifyAccess as verifyAccessOpType} from '#/db/ops/auth/verify-access';",
				filename: 'src/middleware/verify-auth.ts',
			},
			{
				code: "import {type verifyAccess} from '#/db/ops/auth/verify-access';",
				filename: 'src/middleware/verify-auth.ts',
			},
			{
				code: "import {x} from '#/lib/refresh.ts';",
				filename: 'src/middleware/verify-auth.ts',
			},
			{
				code: "export type {x} from '#/db/ops/auth/refresh';",
				filename: 'src/middleware/verify-auth.ts',
			},
			{
				code: "export {type verifyAccess} from '#/db/ops/auth/verify-access';",
				filename: 'src/middleware/verify-auth.ts',
			},
		],
		invalid: [
			{
				code: "import {env} from 'cloudflare:workers';",
				filename: 'src/middleware/verify-auth.ts',
				errors: [{messageId: 'staticWorkersImport'}],
			},
			{
				code: "import {refresh} from '#/db/ops/auth/refresh';",
				filename: 'src/middleware/verify-auth.ts',
				errors: [{messageId: 'staticWorkersImport'}],
			},
			{
				code: "import {verifyAccess} from '#/db/ops/auth/verify-access';",
				filename: 'src/middleware/verify-auth.ts',
				errors: [{messageId: 'staticWorkersImport'}],
			},
			{
				code: "import {verifyAnon} from '#/db/ops/auth/verify-anon.ts';",
				filename: 'src/middleware/verify-anon.ts',
				errors: [{messageId: 'staticWorkersImport'}],
			},
			{
				code: "import {withPreAuthHashing} from '#/db/ops/auth/_pre-auth-hasher.ts';",
				filename: 'src/middleware/_run-op.server.ts',
				errors: [{messageId: 'staticWorkersImport'}],
			},
			{
				code: "import refreshDefault from '#/db/ops/auth/refresh.ts';",
				filename: 'src/middleware/verify-auth.ts',
				errors: [{messageId: 'staticWorkersImport'}],
			},
			{
				code: "import * as refreshNs from '#/db/ops/auth/refresh.ts';",
				filename: 'src/middleware/verify-auth.ts',
				errors: [{messageId: 'staticWorkersImport'}],
			},
			{
				code: "export {refresh} from '#/db/ops/auth/refresh';",
				filename: 'src/middleware/verify-auth.ts',
				errors: [{messageId: 'staticWorkersImport'}],
			},
			{
				code: "export * from '#/db/ops/auth/verify-access';",
				filename: 'src/middleware/verify-auth.ts',
				errors: [{messageId: 'staticWorkersImport'}],
			},
			{
				code: "export {type x, refresh} from '#/db/ops/auth/refresh';",
				filename: 'src/middleware/verify-auth.ts',
				errors: [{messageId: 'staticWorkersImport'}],
			},
		],
	},
)

tester.run('wunstart/no-single-session-revoke', noSingleSessionRevokeRule, {
	valid: [
		'export const signOutAll = createOpsFn({});',
		'export const revokeForReuse = createOpsFn({});',
		'export const revokeAllSessions = createOpsFn({});',
		'export const listSessions = createOpsFn({});',
		'const revokeSession = createOpsFn({});',
		'export const signOutAllDevices = defineRule({});',
	],
	invalid: [
		{
			code: 'export const revokeSession = createOpsFn({});',
			errors: [{messageId: 'singleSessionRevoke'}],
		},
		{
			code: 'export function revokeSessionById() {}',
			errors: [{messageId: 'singleSessionRevoke'}],
		},
		{
			code: 'const revokeSession = createOpsFn({}); export {revokeSession};',
			errors: [{messageId: 'singleSessionRevoke'}],
		},
		{
			code: 'const x = createOpsFn({}); export {x as revokeSession};',
			errors: [{messageId: 'singleSessionRevoke'}],
		},
		{
			code: 'export default function revokeSession() {}',
			errors: [{messageId: 'singleSessionRevoke'}],
		},
		{
			code: 'export const a = 1, revokeSession = createOpsFn({});',
			errors: [{messageId: 'singleSessionRevoke'}],
		},
		{
			code: 'export const revokeSessionFallback = createOpsFn({});',
			errors: [{messageId: 'singleSessionRevoke'}],
		},
		{
			code: 'export const revokeSessionAllowance = createOpsFn({});',
			errors: [{messageId: 'singleSessionRevoke'}],
		},
		{
			code: 'export const revokeSessionCaller = createOpsFn({});',
			errors: [{messageId: 'singleSessionRevoke'}],
		},
	],
})

tester.run('wunstart/email-layer-allowlist', emailLayerAllowlistRule, {
	valid: [
		{
			code: "import {emailLayer} from '#/email/layer.ts';",
			filename: 'src/server-fns/handle-email-request-passcode.ts',
		},
		{
			code: "import {emailLayer} from '#/email/layer.ts';",
			filename: 'src/middleware/verify-auth.ts',
		},
		{
			code: "import {renderSignInNotification} from '#/email/templates/sign-in-notification.tsx';",
			filename: 'src/db/ops/auth/password-sign-in.ts',
		},
		{
			code: "export type {x} from '#/email/layer.ts';",
			filename: 'src/routes/settings.tsx',
		},
		{
			code: "import {x} from '#/server-fns/handle-email-request-passcode.ts';",
			filename: 'src/routes/settings.tsx',
		},
		{
			code: "import {x} from '#/lib/nicamail/x.ts';",
			filename: 'src/routes/settings.tsx',
		},
		{
			code: "export {type renderVerifyEmail} from '#/email/templates/verify-email.tsx';",
			filename: 'src/routes/sign-up.tsx',
		},
		{
			code: "import type {EmailService} from '#/email/service.ts';",
			filename: 'src/routes/settings.tsx',
		},
		{
			code: "import {PASSCODE_MAX_ATTEMPTS} from '#/db/ops/auth/strategies/email/consts.ts';",
			filename: 'src/routes/_dev/docs/-components/feature-explorer/reference/auth-panel.tsx',
		},
	],
	invalid: [
		{
			code: "import {emailLayer} from '#/email/layer.ts';",
			filename: 'src/routes/settings.tsx',
			errors: [{messageId: 'emailLayerOutsideAllowlist'}],
		},
		{
			code: "import {renderVerifyEmail} from '#/email/templates/verify-email.tsx';",
			filename: 'src/routes/sign-up.tsx',
			errors: [{messageId: 'emailLayerOutsideAllowlist'}],
		},
		{
			code: "import {x} from '../../email/layer.ts';",
			filename: 'src/routes/settings.tsx',
			errors: [{messageId: 'emailLayerOutsideAllowlist'}],
		},
		{
			code: "export {x} from '#/email/layer.ts';",
			filename: 'src/routes/settings.tsx',
			errors: [{messageId: 'emailLayerOutsideAllowlist'}],
		},
		{
			code: "export {type x, emailLayer} from '#/email/layer.ts';",
			filename: 'src/routes/settings.tsx',
			errors: [{messageId: 'emailLayerOutsideAllowlist'}],
		},
		{
			code: "export * from '#/email/templates/verify-email.tsx';",
			filename: 'src/routes/sign-up.tsx',
			errors: [{messageId: 'emailLayerOutsideAllowlist'}],
		},
		{
			code: "const m = await import('#/email/layer.ts');",
			filename: 'src/routes/settings.tsx',
			errors: [{messageId: 'emailLayerOutsideAllowlist'}],
		},
	],
})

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
				import {createServerFn as makeServerFn} from '@tanstack/react-start'
				import {requireAuth as signedIn} from '#/middleware/require-auth.ts'
				export const handleGet = makeServerFn({method: 'GET'})
					.middleware([signedIn])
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
				import * as guards from '#/middleware/guards.ts'
				export const handleGet = createServerFn({method: 'GET'})
					.middleware([guards.requireAuth])
					.handler(async () => null)
			`,
		},
		{
			code: `
				import {buildThing} from '#/lib/build.ts'
				export const notAServerFn = buildThing({method: 'GET'})
					.middleware([rateLimit])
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
				import * as guards from '#/middleware/guards.ts'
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
	],
})
