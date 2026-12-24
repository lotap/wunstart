import * as Planetscale from '@alchemy.run/planetscale'
import * as Effect from 'effect/Effect'

/**
 * The provider's credentials, re-exported so `alchemy.run.ts` names no vendor.
 * Swapping providers changes this module, not the stack.
 */
export const databaseProviders = Planetscale.providers()

export const ProdDb = Effect.gen(function* () {
	const database = yield* Planetscale.PostgresDatabase('app-db', {
		region: {slug: 'aws-us-east-2'},
		clusterSize: 'PS_5',
		replicas: 0,
		migrations: './src/db/migrations',
		deletionProtection: true,
	})

	const appRole = yield* Planetscale.PostgresRole('app-role', {
		database,
		branch: 'main',
		inheritedRoles: ['pg_read_all_data', 'pg_write_all_data'],
	})

	// Read-only operator credential for Drizzle Studio; the app keeps appRole.
	const studioRole = yield* Planetscale.PostgresRole('studio-role', {
		database,
		branch: 'main',
		inheritedRoles: ['pg_read_all_data'],
	})

	return {database, appRole, studioDatabaseUrl: studioRole.connectionUrl}
})
