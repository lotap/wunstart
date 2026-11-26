#!/bin/sh
# db:migrate:prod: guarded break-glass migration path. The default deploy
# applies committed migrations through Alchemy's PostgresDatabase; this script
# exists for recovery. It reads DATABASE_URL from the exported environment, so
# a branch URL in .env.local cannot shadow the production URL.
# Usage: PROD_MIGRATE_CONFIRM=1 DATABASE_URL='<direct prod url>' bun run db:migrate:prod
set -eu

DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$DIR/../.." && pwd -P)"
cd "$ROOT"

if [ -z "${DATABASE_URL:-}" ]; then
	echo "FAIL DATABASE_URL is not set" >&2
	echo "hint: DATABASE_URL='<direct production connection string>' bun run db:migrate:prod" >&2
	exit 1
fi

if [ "${PROD_MIGRATE_CONFIRM:-}" != "1" ]; then
	echo "FAIL PROD_MIGRATE_CONFIRM is not set to 1" >&2
	echo "hint: PROD_MIGRATE_CONFIRM=1 DATABASE_URL='<direct production connection string>' bun run db:migrate:prod" >&2
	exit 1
fi

# Reject loopback hosts: a local DATABASE_URL means the operator picked up the
# wrong shell env, not the production database. Parse with the runtime
# dispatcher, not sed: a password containing '@' defeats a hostname regex.
if ! sh "$ROOT/tools/pkg-scripts/run-ts.sh" tools/pkg-scripts/check-prod-db-url.ts "$DATABASE_URL"; then
	exit 1
fi

echo "WARN this command runs outside Alchemy; __alchemy_migrations will not record it." >&2
echo "WARN prefer 'bun run alchemy deploy --stage prod'; use this only for recovery." >&2

PATH="$ROOT/node_modules/.bin:$PATH"
export PATH

exec drizzle-kit "$@"
