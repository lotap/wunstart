#!/bin/sh
# Isolated Alchemy CLI entry. A package script that runs the bin directly lets
# its Bun child load .env.production/.env.local; this wrapper starts the bin
# under `bun --no-env-file` instead. Every deployed command goes through
# `bun run alchemy <command>`.
set -eu

DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
ROOT=$(CDPATH= cd -- "$DIR/../.." && pwd -P)
cd "$ROOT"
PATH="$ROOT/node_modules/.bin:$PATH"
export PATH
unset npm_execpath

exec bun --no-env-file "$ROOT/node_modules/.bin/alchemy" "$@"
