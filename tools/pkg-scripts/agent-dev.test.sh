#!/bin/sh
# Optional local smoke script for agent-dev's lifecycle. Creates a throwaway
# checkout with a fake dev forwarder so it never touches real servers. Run it
# directly after changing agent-dev.sh; it is not a gate.
set -u

DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
ROOT=$(CDPATH= cd -- "$DIR/../.." && pwd -P)
TEST_ROOT="$ROOT/.tmp/agent-dev-test.$$"
PASSES=0
FAILS=0

cleanup() {
	pkill -f "$TEST_ROOT" 2>/dev/null || true
	rm -rf "$TEST_ROOT"
}

trap cleanup EXIT INT TERM

pass() {
	PASSES=$((PASSES + 1))
	printf 'ok   %s\n' "$1"
}

fail() {
	FAILS=$((FAILS + 1))
	printf 'FAIL %s\n' "$1"
}

assert_contains() {
	case "$1" in
		*"$2"*) pass "$3" ;;
		*)
			printf '  got: %s\n' "$1"
			fail "$3"
			;;
	esac
}

assert_gone() {
	if kill -0 "$1" 2>/dev/null; then
		fail "$2"
	else
		pass "$2"
	fi
}

find_ports() {
	node -e '
		const net = require("node:net")
		const start = Number(process.argv[1])
		const end = Number(process.argv[2])
		const count = Number(process.argv[3])
		const found = []
		const probe = (port) =>
			new Promise((resolve) => {
				const server = net.createServer()
				server.once("error", () => resolve(false))
				server.listen(port, () => server.close(() => resolve(true)))
			})
		;(async () => {
			for (let port = start; port <= end && found.length < count; port += 1) {
				if (await probe(port)) found.push(port)
			}
			if (found.length < count) process.exit(1)
			console.log(found.join(" "))
		})()
	' "$1" "$2" "$3"
}

if ! AGENT_PORTS=$(find_ports 3100 3199 3); then
	echo 'FAIL could not find three free agent ports'
	exit 1
fi

if ! HUMAN=$(find_ports 3300 3399 1); then
	echo 'FAIL could not find a free human port'
	exit 1
fi

set -- $AGENT_PORTS
SHARED=$1
FRESH=$2

HEALTH_TRIES=10

mkdir -p "$TEST_ROOT/tools/pkg-scripts" "$TEST_ROOT/.tmp"

cp "$ROOT/tools/pkg-scripts/agent-dev.sh" "$TEST_ROOT/tools/pkg-scripts/agent-dev.sh"

cat >"$TEST_ROOT/tools/pkg-scripts/install-deps.sh" <<'FAKE_DEPS'
#!/bin/sh
exit 0
FAKE_DEPS

cat >"$TEST_ROOT/tools/pkg-scripts/dev.sh" <<'FAKE_DEV'
#!/bin/sh
# agent-dev starts this with --agent; the port and role come from the env.
exec node "$(dirname "$0")/dev-forward.ts" --role agent --port "${AGENT_DEV_PORT:?}"
FAKE_DEV

cat >"$TEST_ROOT/tools/pkg-scripts/dev-forward.ts" <<'FAKE_FORWARD'
// Minimal stand-in for the real forwarder: one HTTP listener and one child.
import http from 'node:http'
import {spawn} from 'node:child_process'

const port = Number(process.argv[process.argv.indexOf('--port') + 1])
const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {stdio: 'ignore'})
const server = http.createServer((_, res) => res.end('ok'))
server.listen(port)
const stop = () => {
	server.close()
	child.kill('SIGTERM')
	process.exit(0)
}
process.on('SIGTERM', stop)
process.on('SIGINT', stop)
FAKE_FORWARD

run_agent() {
	(
		cd "$TEST_ROOT" || exit 1
		DEV_PORT=$HUMAN AGENT_DEV_PORT=$SHARED AGENT_DEV_MAX_SERVERS=4 \
			ALCHEMY_STAGE="dev_test_$$" VITE_COOKIE_SUFFIX="test_$$" \
			AGENT_DEV_HEALTH_TRIES=$HEALTH_TRIES \
			sh tools/pkg-scripts/agent-dev.sh __wunstart_agent_dev_env_loaded start "$@" 2>&1
	)
}

# 1. Start, then reuse, the shared agent server.
shared_out=$(run_agent)
assert_contains "$shared_out" 'shared agent dev server started' 'start shared server'
SHARED_PID=$(lsof -ti ":$SHARED" -sTCP:LISTEN | head -n 1)

reuse_out=$(run_agent)
assert_contains "$reuse_out" 'reused the shared agent dev server' 'reuse shared server'

# 2. Fresh start and graceful stop.
fresh_out=$(run_agent --fresh)
assert_contains "$fresh_out" 'fresh agent dev server started' 'start fresh server'
FRESH_PORT=$(printf '%s\n' "$fresh_out" | sed -n 's/^port: //p' | head -n 1)
FRESH_PID=$(lsof -ti ":$FRESH_PORT" -sTCP:LISTEN | head -n 1)
fresh_stop_out=$(cd "$TEST_ROOT" && DEV_PORT=$HUMAN AGENT_DEV_PORT=$SHARED \
	sh tools/pkg-scripts/agent-dev.sh __wunstart_agent_dev_env_loaded stop --port "$FRESH_PORT" 2>&1)
assert_contains "$fresh_stop_out" 'stopped fresh agent dev server' 'stop fresh server'
assert_gone "$FRESH_PID" 'fresh stop ends its listener'

# 3. Status reports the shared server without changing it.
status_out=$(cd "$TEST_ROOT" && DEV_PORT=$HUMAN AGENT_DEV_PORT=$SHARED \
	sh tools/pkg-scripts/agent-dev.sh __wunstart_agent_dev_env_loaded status 2>&1)
assert_contains "$status_out" "$SHARED" 'status lists the shared port'
assert_contains "$status_out" 'shared' 'status names the role'

# 4. Shared is not stoppable by the agent command.
refuse_out=$(cd "$TEST_ROOT" && DEV_PORT=$HUMAN AGENT_DEV_PORT=$SHARED \
	sh tools/pkg-scripts/agent-dev.sh __wunstart_agent_dev_env_loaded stop --port "$SHARED" 2>&1)
assert_contains "$refuse_out" 'refusing to stop the shared agent server' 'refuse to stop shared'

kill "$SHARED_PID" 2>/dev/null || true

printf '\n%s passed, %s failed\n' "$PASSES" "$FAILS"
[ "$FAILS" -eq 0 ]
