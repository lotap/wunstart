import {sql} from 'drizzle-orm'
import type {SQL} from 'drizzle-orm'
import {Schema} from 'effect'

import {PGVerboseInterval} from './validators.ts'

/**
 * The audited home for non-parameterized drizzle raw SQL (`sql.raw` /
 * `sql.identifier`). Prefer parameterized `sql` templates or `sql.placeholder`;
 * never pass request data into this module. Add only narrow, fixed-shape
 * static fragments here, keeping emitted SQL identical so `db:generate`
 * reports no schema change.
 */

/** A DDL default cannot bind a param, so the fixed interval literal is spliced. */
export const rawSqlNowPlusInterval = (interval: string): SQL => {
	if (!Schema.is(PGVerboseInterval)(interval)) {
		throw new Error(`Expected a Postgres verbose interval literal, got: ${String(interval)}`)
	}

	return sql.raw(`now() + '${interval}'::interval`)
}
