import {RuleTester} from 'oxlint/plugins-dev'

import {emailLayerAllowlistRule} from './email-layer-allowlist.ts'
import {noSingleSessionRevokeRule} from './no-single-session-revoke.ts'
import {noStaticWorkersImportInMiddlewareRule} from './no-static-workers-import-in-middleware.ts'
import {serverFnBuildersRule} from './server-fn-builders.ts'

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
		{
			code: "import {transports} from '#/email/transports/registry.ts';",
			filename: 'src/infra/email.ts',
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
			code: "import {transports} from '#/email/transports/registry.ts';",
			filename: 'src/infra/website.ts',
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

tester.run('wunstart/server-fn-builders', serverFnBuildersRule, {
	valid: [
		{
			code: "import {createServerFn} from '@tanstack/react-start'\nexport const createAuthenticatedServerFn = createServerFn().middleware([requireAuth])",
			filename: '/repo/src/server-fns/_create-server-fn.ts',
		},
		{
			code: "import {createAuthenticatedServerFn} from './_create-server-fn.ts'\nexport const handleExample = createAuthenticatedServerFn({method: 'GET'}).handler(async () => null)",
			filename: 'src/server-fns/handle-example.ts',
		},
		{
			code: "import {useServerFn} from '@tanstack/react-start'",
			filename: 'src/components/auth/email-change.tsx',
		},
		{
			code: "import type {createServerFn} from '@tanstack/react-start'",
			filename: 'src/server-fns/handle-example.ts',
		},
		{
			code: "import {type createServerFn, useServerFn} from '@tanstack/react-start'",
			filename: 'src/server-fns/handle-example.ts',
		},
		{
			code: "import {useServerFn, type createServerFn as RawFactory} from '@tanstack/react-start'",
			filename: 'src/server-fns/handle-example.ts',
		},
		{
			code: "import {type useServerFn as createServerFn, useServerFn} from '@tanstack/react-start'",
			filename: 'src/server-fns/handle-example.ts',
		},
		{
			code: "export {type createServerFn, useServerFn} from '@tanstack/react-start'",
			filename: 'src/server-fns/handle-example.ts',
		},
		{
			code: "export {type useServerFn as createServerFn} from '@tanstack/react-start'",
			filename: 'src/server-fns/handle-example.ts',
		},
		{
			code: "export type {createServerFn} from '@tanstack/react-start'",
			filename: 'src/server-fns/handle-example.ts',
		},
		{
			code: "const m = await import('./helper.ts')",
			filename: 'src/server-fns/handle-example.ts',
		},
	],
	invalid: [
		{
			code: "import {createServerFn} from '@tanstack/react-start'\nexport const handleLeak = createServerFn({method: 'POST'}).handler(async () => null)",
			filename: 'src/server-fns/handle-leak.ts',
			errors: [{messageId: 'serverFnBuilder'}, {messageId: 'serverFnBuilder'}],
		},
		{
			code: "import {createServerFn as rawServerFn} from '@tanstack/react-start'\nexport const handleLeak = rawServerFn({method: 'POST'}).handler(async () => null)",
			filename: 'src/server-fns/handle-leak.ts',
			errors: [{messageId: 'serverFnBuilder'}],
		},
		{
			code: "import * as start from '@tanstack/react-start'\nexport const handleLeak = start.createServerFn({method: 'POST'}).handler(async () => null)",
			filename: 'src/routes/settings/-components/leak.ts',
			errors: [{messageId: 'serverFnBuilder'}, {messageId: 'serverFnBuilder'}],
		},
		{
			code: "export {createServerFn} from '@tanstack/react-start'",
			filename: 'src/server-fns/handle-leak.ts',
			errors: [{messageId: 'serverFnBuilder'}],
		},
		{
			code: "export * from '@tanstack/start-client-core'",
			filename: 'src/server-fns/handle-leak.ts',
			errors: [{messageId: 'serverFnBuilder'}],
		},
		{
			code: "const start = await import('@tanstack/react-start')",
			filename: 'src/server-fns/handle-leak.ts',
			errors: [{messageId: 'serverFnBuilder'}],
		},
		{
			code: "export const handleLeak = createServerFn({method: 'POST'}).handler(async () => null)",
			filename: 'src/routes/settings/-components/leak.ts',
			errors: [{messageId: 'serverFnBuilder'}],
		},
		{
			code: "export const handleLeak = start.createServerFn({method: 'POST'}).handler(async () => null)",
			filename: 'src/routes/settings/-components/leak.ts',
			errors: [{messageId: 'serverFnBuilder'}],
		},
		{
			code: "import {type useServerFn, createServerFn} from '@tanstack/react-start'\nexport const handleLeak = createServerFn({method: 'POST'}).handler(async () => null)",
			filename: 'src/server-fns/handle-leak.ts',
			errors: [{messageId: 'serverFnBuilder'}, {messageId: 'serverFnBuilder'}],
		},
		{
			code: "export {type useServerFn, createServerFn} from '@tanstack/react-start'",
			filename: 'src/server-fns/handle-leak.ts',
			errors: [{messageId: 'serverFnBuilder'}],
		},
		{
			code: "export {type createServerFn as RawFactory, createServerFn} from '@tanstack/react-start'",
			filename: 'src/server-fns/handle-leak.ts',
			errors: [{messageId: 'serverFnBuilder'}],
		},
	],
})
