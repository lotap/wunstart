#!/bin/sh
# Isolated Alchemy CLI entry. A package script that runs the bin directly lets
# its Bun child load .env.production/.env.local; this wrapper starts the bin
# under `bun --no-env-file` instead. Node never auto-loads env files, so the
# fallback holds the same isolation. Every deployed command goes through
# `bun run alchemy <command>`.
#
# `plan` and `deploy` resolve and validate deploy env through Varlock first.
# Varlock loads `.env.schema` plus whichever production layers exist, in
# precedence order: `.env.production` (tracked non-secrets),
# `.env.production.local` (gitignored local encrypted values or bootstrap
# credentials), and `.env.provider` (tracked provider refs; highest
# precedence). It never loads `.env.local` or `.env.development`; `--inject
# vars` omits the serialized config blob and `--no-env-file` keeps Bun from
# loading env files in the child.
set -eu

DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
ROOT=$(CDPATH= cd -- "$DIR/../.." && pwd -P)
cd "$ROOT"
PATH="$ROOT/node_modules/.bin:$PATH"
export PATH
unset npm_execpath

run_wrapped() {
	# Opt out of Varlock telemetry for the deploy command only; dev keeps its env.
	VARLOCK_TELEMETRY_DISABLED=1
	DO_NOT_TRACK=1
	export VARLOCK_TELEMETRY_DISABLED DO_NOT_TRACK

	if [ ! -f "$ROOT/node_modules/varlock/bin/cli.js" ]; then
		echo "FAIL varlock CLI is missing (node_modules/varlock/bin/cli.js)" >&2
		echo "hint: run this checkout’s install-deps script with the package manager you use" >&2
		exit 1
	fi

	# Reject plaintext @sensitive assignments in active deploy layers before
	# Varlock resolves and injects them into Alchemy.
	sh "$ROOT/tools/pkg-scripts/run-ts.sh" --no-env-file tools/pkg-scripts/check-deploy-secrets.ts

	# Build optional layer flags in order; paths are fixed relative names with
	# no spaces, so unquoted expansion through IFS is safe.
	layers=""
	if [ -f "$ROOT/.env.production" ]; then
		layers="$layers --path .env.production"
	fi
	if [ -f "$ROOT/.env.production.local" ]; then
		layers="$layers --path .env.production.local"
	fi
	if [ -f "$ROOT/.env.provider" ]; then
		layers="$layers --path .env.provider"
	fi

	if command -v bun >/dev/null 2>&1; then
		# shellcheck disable=SC2086 # fixed layer paths, no spaces
		exec bun --no-env-file "$ROOT/node_modules/varlock/bin/cli.js" run \
			--inject vars --path .env.schema $layers -- \
			bun --no-env-file "$ROOT/node_modules/.bin/alchemy" "$@"
	fi

	if command -v node >/dev/null 2>&1; then
		# shellcheck disable=SC2086 # fixed layer paths, no spaces
		exec node "$ROOT/node_modules/varlock/bin/cli.js" run \
			--inject vars --path .env.schema $layers -- \
			node "$ROOT/node_modules/.bin/alchemy" "$@"
	fi

	echo "FAIL no JS runtime found for the Varlock and Alchemy CLIs (need bun or node)" >&2
	exit 1
}

# Find the subcommand after any global flags. Value-taking global flags skip
# their value so e.g. `alchemy --no-input --log-level info deploy` still wraps.
subcommand=
skip_value=0

for arg in "$@"; do
	if [ "$skip_value" -eq 1 ]; then
		skip_value=0
		continue
	fi

	case "$arg" in
		-h | --help | -v | --version)
			subcommand=
			break
			;;
		--completions | --log-level | --log-format)
			skip_value=1
			;;
		--completions=* | --log-level=* | --log-format=*)
			;;
		--no-input | --fast-distilled | -*)
			;;
		*)
			subcommand=$arg
			break
			;;
	esac
done

case "$subcommand" in
	plan | deploy)
		run_wrapped "$@"
		;;
esac

if command -v bun >/dev/null 2>&1; then
	exec bun --no-env-file "$ROOT/node_modules/.bin/alchemy" "$@"
fi

if command -v node >/dev/null 2>&1; then
	exec node "$ROOT/node_modules/.bin/alchemy" "$@"
fi

echo "FAIL no JS runtime found for the Alchemy CLI (need bun or node)" >&2
exit 1
