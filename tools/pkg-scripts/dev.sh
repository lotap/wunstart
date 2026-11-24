#!/bin/sh
# Human dev entry. The package script loads .env.development/.env.local, then
# this starts `alchemy dev` through the fixed-port forwarder. Never run the
# bare alchemy bin here: under a package script it re-execs Bun and reloads
# env files.
set -eu

DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
ROOT=$(CDPATH= cd -- "$DIR/../.." && pwd -P)
cd "$ROOT"

role=human

if [ "${1:-}" = "--agent" ]; then
	role=agent
fi

if [ "$role" = "agent" ]; then
	port=${AGENT_DEV_PORT:-}
else
	port=${DEV_PORT:-}
fi

if [ -z "$port" ]; then
	echo "FAIL ${role} dev port is missing" >&2
	echo "hint: run branch-env (writes .env.local), then re-run this command" >&2
	exit 1
fi

stage=${ALCHEMY_STAGE:-}

if [ -z "$stage" ]; then
	if [ -z "${VITE_COOKIE_SUFFIX:-}" ]; then
		echo "FAIL ALCHEMY_STAGE and VITE_COOKIE_SUFFIX are both missing" >&2
		echo "hint: run branch-env (writes .env.local), then re-run dev" >&2
		exit 1
	fi

	stage="dev_$VITE_COOKIE_SUFFIX"
fi

exec sh tools/pkg-scripts/run-ts.sh tools/pkg-scripts/dev-forward.ts \
	--role "$role" \
	--port "$port" \
	--stage "$stage"
