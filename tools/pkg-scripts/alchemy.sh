#!/bin/sh
# Isolated Alchemy CLI entry. A package script that runs the bin directly lets
# its Bun child load .env.production/.env.local; this wrapper starts the bin
# under `bun --no-env-file` instead. Node never auto-loads env files, so the
# fallback holds the same isolation. Every deployed command goes through
# `bun run alchemy <command>`.
set -eu

DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
ROOT=$(CDPATH= cd -- "$DIR/../.." && pwd -P)
cd "$ROOT"
PATH="$ROOT/node_modules/.bin:$PATH"
export PATH
unset npm_execpath

if command -v bun >/dev/null 2>&1; then
	exec bun --no-env-file "$ROOT/node_modules/.bin/alchemy" "$@"
fi

if command -v node >/dev/null 2>&1; then
	exec node "$ROOT/node_modules/.bin/alchemy" "$@"
fi

echo "FAIL no JS runtime found for the Alchemy CLI (need bun or node)" >&2
exit 1
