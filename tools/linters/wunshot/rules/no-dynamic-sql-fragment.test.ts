import {RuleTester} from 'oxlint/plugins-dev'

import {noDynamicSqlFragmentRule} from './no-dynamic-sql-fragment.ts'

const tester = new RuleTester({languageOptions: {parserOptions: {lang: 'ts'}}})

tester.run('wunshot/no-dynamic-sql-fragment', noDynamicSqlFragmentRule, {
	valid: [
		"import {sql} from 'drizzle-orm'; const QUERY = 'select 1'; sql.raw(QUERY);",
		"import {sql} from 'drizzle-orm'; sql.raw('select 1');",
		"import {sql} from 'drizzle-orm'; sql.raw(`select 1`);",
		"import {sql} from 'drizzle-orm'; import {PASSCODE_EXPIRATION} from './consts.ts'; sql.raw(`now() + '${PASSCODE_EXPIRATION}'::interval`);",
		"import {sql} from 'drizzle-orm'; import {PENALTY_INTERVAL_INITIAL} from './consts.ts'; sql.raw(PENALTY_INTERVAL_INITIAL);",
		"import {sql} from 'drizzle-orm'; import {COL} from './consts.ts'; sql.raw('select ' + COL);",
		"import {sql} from 'drizzle-orm'; import {COL} from './consts.ts'; sql.raw(COL as string);",
		"import {sql} from 'drizzle-orm'; sql.identifier('users');",
		"import {sql as drizzleSql} from 'drizzle-orm'; const COLUMN = 'email'; drizzleSql.identifier(COLUMN);",
		"import * as drizzle from 'drizzle-orm'; const COLUMN = 'email'; drizzle.sql.identifier(COLUMN);",
		"const drizzle = await import('drizzle-orm'); const COLUMN = 'email'; drizzle.sql.identifier(COLUMN);",
		// Unrelated local objects, imports, and other drizzle methods stay allowed.
		'const sql = {raw: (value: string) => value}; sql.raw(userInput);',
		"import {sql} from 'drizzle-orm'; sql.mapWith(() => userInput);",
		"import {sql} from 'drizzle-orm'; sql['mapWith'](() => userInput);",
		"import {sql} from 'drizzle-orm'; const s = sql; s.identifier('users');",
		"import {sql} from 'drizzle-orm'; const {identifier} = sql; identifier('users');",
		"import * as drizzle from 'drizzle-orm'; const {sql} = drizzle; sql.identifier('users');",
		"import {raw} from './util.ts'; raw(userInput);",
		"import * as ns from './util.ts'; ns.identifier(userInput);",
		"import * as ns from 'some-lib'; ns.raw(userInput);",
		"import {getThing} from './util.ts'; getThing().raw(userInput);",
		"const m = await import('./x.ts'); m.raw(userInput);",
		'foo.raw(userInput);',
		'mysql.raw(userInput);',
		'mysql.sql.raw(userInput);',
		"import {sql} from 'some-lib'; sql.raw(userInput);",
		'const {raw} = {raw: (value: string) => value}; raw(userInput);',
		"import {sql} from 'drizzle-orm'; const C = {sql: {raw: (v: string) => v}}; C.sql.raw(userInput);",
		// Static module-level const provenance recurses through local const
		// initializers to static text; imported identifiers stay opaque static.
		"import {sql} from 'drizzle-orm'; const A = 'a'; const B = `${A}b`; sql.raw(`${B}c`);",
		"import {sql} from 'drizzle-orm'; import {COL} from './consts.ts'; const ALIAS = COL; sql.raw(ALIAS);",
		// Sequence expressions classify by their final expression.
		"import {sql} from 'drizzle-orm'; (0, sql.raw)('select 1');",
		"import {sql} from 'drizzle-orm'; (0, sql).raw('select 1');",
		// Static computed destructuring keys stay direct routes.
		"import {sql} from 'drizzle-orm'; const k = 'identifier'; const {[k]: ident} = sql; ident('users');",
		// Boundary: wrappers, parameters, holders, conditionals, function results,
		// array destructuring, and .bind/spread forms are out of lint scope
		// (review-enforced; keep sql imports direct).
		"import {sql} from './wrap.ts'; sql.raw(userInput);",
		"import {sql} from 'drizzle-orm'; function run(s: any) { s.raw(userInput); } run(sql);",
		"import {sql} from 'drizzle-orm'; const C = {s: sql}; C.s.raw(userInput);",
		"import {sql} from 'drizzle-orm'; const s = cond ? sql : sql; s.raw(userInput);",
		"import {sql} from 'drizzle-orm'; function getSql() { return sql; } getSql().raw(userInput);",
		"import {sql} from 'drizzle-orm'; const [raw] = [sql.raw]; raw(userInput);",
		"import {sql} from 'drizzle-orm'; function f(s: any) { s.raw(userInput); } f.bind(null, sql)();",
		"import {sql} from 'drizzle-orm'; const holder = {}; function f(h: any) { h.s.raw(userInput); } f({...holder, s: sql});",
	],
	invalid: [
		{
			code: "import {sql} from 'drizzle-orm'; sql.raw(userInput);",
			errors: [
				{
					messageId: 'dynamicSqlFragment',
					line: 1,
					column: 33,
					endLine: 1,
					endColumn: 51,
				},
			],
		},
		{
			code: "import {sql} from 'drizzle-orm'; sql.raw(req.body.column);",
			errors: [{messageId: 'dynamicSqlFragment'}],
		},
		{
			code: "import {sql} from 'drizzle-orm'; sql.identifier(req.body.column);",
			errors: [{messageId: 'dynamicSqlFragment'}],
		},
		{
			code: "import {sql} from 'drizzle-orm'; const VALUE = 'x'; function run(VALUE: string) { sql.raw(VALUE); }",
			errors: [{messageId: 'dynamicSqlFragment'}],
		},
		{
			code: "import {sql} from 'drizzle-orm'; const VALUE = 'x'; function run() { const VALUE = 'y'; sql.raw(VALUE); }",
			errors: [{messageId: 'dynamicSqlFragment'}],
		},
		{
			code: "import {sql} from 'drizzle-orm'; sql.raw(`select ${userInput}`);",
			errors: [{messageId: 'dynamicSqlFragment'}],
		},
		{
			code: "import {sql} from 'drizzle-orm'; sql.raw(getValue());",
			errors: [{messageId: 'dynamicSqlFragment'}],
		},
		{
			code: "import {sql} from 'drizzle-orm'; let VALUE = 'x'; sql.raw(VALUE);",
			errors: [{messageId: 'dynamicSqlFragment'}],
		},
		{
			code: "import * as drizzle from 'drizzle-orm'; drizzle.sql.raw(userInput);",
			errors: [{messageId: 'dynamicSqlFragment'}],
		},
		{
			code: "import {sql as drizzleSql} from 'drizzle-orm'; drizzleSql.identifier(req.body.column);",
			errors: [{messageId: 'dynamicSqlFragment'}],
		},
		{
			code: "const drizzle = await import('drizzle-orm'); drizzle.sql.raw(userInput);",
			errors: [{messageId: 'dynamicSqlFragment'}],
		},
		{
			code: "import {sql} from 'drizzle-orm'; sql['raw'](userInput);",
			errors: [{messageId: 'dynamicSqlFragment'}],
		},
		{
			code: "import {sql} from 'drizzle-orm'; sql['identifier'](req.body.column);",
			errors: [{messageId: 'dynamicSqlFragment'}],
		},
		{
			code: "import {sql} from 'drizzle-orm'; sql[`raw`](userInput);",
			errors: [{messageId: 'dynamicSqlFragment'}],
		},
		{
			code: "import {sql} from 'drizzle-orm'; sql[method](userInput);",
			errors: [{messageId: 'dynamicSqlFragment'}],
		},
		{
			code: "import {sql} from 'drizzle-orm'; sql.raw<T>(userInput);",
			errors: [{messageId: 'dynamicSqlFragment'}],
		},
		{
			code: "import {sql} from 'drizzle-orm'; const s = sql; s.raw(userInput);",
			errors: [{messageId: 'dynamicSqlFragment'}],
		},
		{
			code: "const drizzle = await import('drizzle-orm'); const d = drizzle; d['sql']['raw'](userInput);",
			errors: [{messageId: 'dynamicSqlFragment'}],
		},
		{
			code: "import {sql} from 'drizzle-orm'; const {raw} = sql; raw(userInput);",
			errors: [{messageId: 'dynamicSqlFragment'}],
		},
		{
			code: "import {sql} from 'drizzle-orm'; const {identifier: ident} = sql; ident(req.body.column);",
			errors: [{messageId: 'dynamicSqlFragment'}],
		},
		{
			code: "import {sql} from 'drizzle-orm'; const raw = sql.raw; raw(userInput);",
			errors: [{messageId: 'dynamicSqlFragment'}],
		},
		{
			code: "import * as drizzle from 'drizzle-orm'; drizzle.sql['raw'](userInput);",
			errors: [{messageId: 'dynamicSqlFragment'}],
		},
		{
			// Computed namespace access routes the method indirectly.
			code: "import * as drizzle from 'drizzle-orm'; drizzle[method].raw(userInput);",
			errors: [{messageId: 'indirectSqlFragment'}],
		},
		{
			code: "import * as drizzle from 'drizzle-orm'; drizzle[key].sql.raw(userInput);",
			errors: [{messageId: 'indirectSqlFragment'}],
		},
		{
			// Repeated computed access stays indirect.
			code: "import * as drizzle from 'drizzle-orm'; drizzle[k][j].raw(userInput);",
			errors: [{messageId: 'indirectSqlFragment'}],
		},
		{
			code: "import {sql} from 'drizzle-orm'; sql[k][j](userInput);",
			errors: [{messageId: 'indirectSqlFragment'}],
		},
		{
			code: "import * as drizzle from 'drizzle-orm'; let dd = drizzle; dd[k].raw(userInput);",
			errors: [{messageId: 'indirectSqlFragment'}],
		},
		{
			code: "import * as drizzle from 'drizzle-orm'; const {raw} = drizzle[k]; raw(userInput);",
			errors: [{messageId: 'indirectSqlFragment'}],
		},
		{
			// Nested object destructuring through the namespace follows the property path.
			code: "import * as drizzle from 'drizzle-orm'; const {sql: {raw}} = drizzle; raw(userInput);",
			errors: [{messageId: 'dynamicSqlFragment'}],
		},
		{
			code: "import * as drizzle from 'drizzle-orm'; const {sql: {raw}} = drizzle[k]; raw(userInput);",
			errors: [{messageId: 'indirectSqlFragment'}],
		},
		{
			// Dynamic access followed by a static method name stays indirect.
			code: "import {sql} from 'drizzle-orm'; sql[k].raw(userInput);",
			errors: [{messageId: 'indirectSqlFragment'}],
		},
		{
			code: "import * as drizzle from 'drizzle-orm'; drizzle.sql[k].raw(userInput);",
			errors: [{messageId: 'indirectSqlFragment'}],
		},
		{
			code: "import {sql} from 'drizzle-orm'; const {'raw': r} = sql; r(userInput);",
			errors: [{messageId: 'dynamicSqlFragment'}],
		},
		{
			code: "import {sql} from 'drizzle-orm'; const k = 'raw'; const {[k]: r} = sql; r(userInput);",
			errors: [{messageId: 'dynamicSqlFragment'}],
		},
		{
			// Unresolvable computed destructuring keys fail closed as indirect.
			code: "import {sql} from 'drizzle-orm'; function run(key: string) { const {[key]: r} = sql; r(userInput); }",
			errors: [{messageId: 'indirectSqlFragment'}],
		},
		{
			code: "import {sql} from 'drizzle-orm'; let k = 'raw'; const {[k]: r} = sql; r(userInput);",
			errors: [{messageId: 'indirectSqlFragment'}],
		},
		{
			code: "import {sql} from 'drizzle-orm'; const {['r' + suffix]: r} = sql; r(userInput);",
			errors: [{messageId: 'indirectSqlFragment'}],
		},
		{
			code: "import * as drizzle from 'drizzle-orm'; const key = getKey(); const {[key]: s} = drizzle; s.raw(userInput);",
			errors: [{messageId: 'indirectSqlFragment'}],
		},
		{
			// Object destructuring assignment writes are indirect routing.
			code: "import {sql} from 'drizzle-orm'; let raw; ({raw} = sql); raw(userInput);",
			errors: [{messageId: 'indirectSqlFragment'}],
		},
		{
			// Destructuring-assignment use reports at the effective call.
			code: "import {sql} from 'drizzle-orm'; let r; ({raw: r} = sql); r(userInput);",
			errors: [
				{
					messageId: 'indirectSqlFragment',
					line: 1,
					column: 58,
					endLine: 1,
					endColumn: 70,
				},
			],
		},
		{
			code: "import * as drizzle from 'drizzle-orm'; let s; ({sql: s} = drizzle); s.raw(userInput);",
			errors: [{messageId: 'indirectSqlFragment'}],
		},
		{
			code: "import * as drizzle from 'drizzle-orm'; let sql; ({sql} = drizzle); sql.raw(userInput);",
			errors: [{messageId: 'indirectSqlFragment'}],
		},
		{
			code: "import {sql} from 'drizzle-orm'; let r; ({[key]: r} = sql); r(userInput);",
			errors: [{messageId: 'indirectSqlFragment'}],
		},
		{
			code: "import {sql} from 'drizzle-orm'; let raw; ({raw} = sql); raw('select 1');",
			errors: [{messageId: 'indirectSqlFragment'}],
		},
		{
			// Sequence-expression callees classify by their effective expression.
			code: "import {sql} from 'drizzle-orm'; (0, sql.raw)(userInput);",
			errors: [
				{
					messageId: 'dynamicSqlFragment',
					line: 1,
					column: 33,
					endLine: 1,
					endColumn: 56,
				},
			],
		},
		{
			code: "import {sql} from 'drizzle-orm'; (0, sql).raw(userInput);",
			errors: [{messageId: 'dynamicSqlFragment'}],
		},
		{
			// Module-level const provenance requires static text, not runtime values.
			code: "import {sql} from 'drizzle-orm'; const COL = process.env.COL; sql.raw(COL);",
			errors: [{messageId: 'dynamicSqlFragment'}],
		},
		{
			code: "import {sql} from 'drizzle-orm'; const COL = getValue(); sql.raw(COL);",
			errors: [{messageId: 'dynamicSqlFragment'}],
		},
		{
			code: "import {sql} from 'drizzle-orm'; const A = 'a'; const B = getValue(); sql.raw(`${A}${B}`);",
			errors: [{messageId: 'dynamicSqlFragment'}],
		},
		{
			code: "import {sql} from 'drizzle-orm'; const {COL} = config; sql.raw(COL);",
			errors: [{messageId: 'dynamicSqlFragment'}],
		},
		{
			code: "import {sql} from 'drizzle-orm'; const COL = cond ? 'a' : 'b'; sql.raw(COL);",
			errors: [{messageId: 'dynamicSqlFragment'}],
		},
		{
			// TS casts are syntax-only; dynamic arguments still report dynamic.
			code: "import {sql} from 'drizzle-orm'; (sql as any).raw(userInput);",
			errors: [{messageId: 'dynamicSqlFragment'}],
		},
		{
			// Static text does not include member expressions.
			code: "import {sql} from 'drizzle-orm'; const C = {k: 'col'}; sql.raw(C.k);",
			errors: [{messageId: 'dynamicSqlFragment'}],
		},
		{
			// Non-const and assignment bindings are indirect routing even with static args.
			code: "import {sql} from 'drizzle-orm'; let s; s = sql; s.raw(userInput);",
			errors: [{messageId: 'indirectSqlFragment'}],
		},
		{
			code: "import {sql} from 'drizzle-orm'; let s = sql; s.raw('select 1');",
			errors: [{messageId: 'indirectSqlFragment'}],
		},
		{
			code: "import {sql} from 'drizzle-orm'; let {raw} = sql; raw(userInput);",
			errors: [{messageId: 'indirectSqlFragment'}],
		},
		{
			code: "import {sql} from 'drizzle-orm'; sql.raw.call(null, userInput);",
			errors: [{messageId: 'indirectSqlFragment'}],
		},
		{
			code: "import {sql} from 'drizzle-orm'; const r = sql.raw; r.call(null, userInput);",
			errors: [{messageId: 'indirectSqlFragment'}],
		},
		{
			code: "import {sql} from 'drizzle-orm'; const {raw} = sql; raw.call(null, userInput);",
			errors: [{messageId: 'indirectSqlFragment'}],
		},
		{
			code: "import {sql} from 'drizzle-orm'; sql.raw.apply(null, [userInput]);",
			errors: [{messageId: 'indirectSqlFragment'}],
		},
		{
			code: "import {sql} from 'drizzle-orm'; sql.raw.bind(null)(userInput);",
			errors: [{messageId: 'indirectSqlFragment'}],
		},
		{
			code: "import {sql} from 'drizzle-orm'; sql.raw[method](null, userInput);",
			errors: [{messageId: 'indirectSqlFragment'}],
		},
		{
			code: "import {sql} from 'drizzle-orm'; const m = 'call'; sql.raw[m](null, userInput);",
			errors: [{messageId: 'indirectSqlFragment'}],
		},
		{
			code: "import {sql} from 'drizzle-orm'; sql?.raw(userInput);",
			errors: [{messageId: 'dynamicSqlFragment'}],
		},
	],
})
