// Fixed-port dev forwarder: starts `alchemy dev`, reads the printed server URL,
// and serves it on the worktree's public port. The forwarder owns the agent idle
// timer because the Vite watcher lives inside the child and never sees traffic
// through this hop.
//
// Not a package-script entry: `dev.sh` and `agent-dev.sh` start it with the
// runtime dispatcher. It imports only Node builtins so it works before the app
// stack loads.

import {spawn} from 'node:child_process'
import {watch} from 'node:fs'
import {connect, createServer, type Socket} from 'node:net'
import {join} from 'node:path'
import process from 'node:process'

type Role = 'human' | 'agent'

type Options = {
	role: Role
	port: number
	stage: string
}

const DEFAULT_IDLE_MS = 15 * 60 * 1000
const HEALTH_TIMEOUT_MS = 120_000
const SHUTDOWN_TIMEOUT_MS = 5_000

const fail = (message: string, hint?: string): never => {
	console.error(`FAIL ${message}`)

	if (hint !== undefined) console.error(`hint: ${hint}`)
	process.exit(1)
}

function parseInteger(raw: string | undefined, name: string): number {
	const value = Number(raw)

	if (!Number.isInteger(value) || value < 1 || value > 65535) {
		return fail(`${name} is missing or invalid (${raw ?? 'unset'})`, 'run branch-env, then retry')
	}

	return value
}

function parseOptions(argv: ReadonlyArray<string>): Options {
	let role: Role | undefined
	let port: string | undefined
	let stage: string | undefined

	for (let index = 0; index < argv.length; index += 1) {
		const flag = argv[index]
		const value = argv[index + 1]

		switch (flag) {
			case '--role':
				if (value !== 'human' && value !== 'agent') return fail('--role must be human or agent')
				role = value
				index += 1
				break
			case '--port':
				port = value
				index += 1
				break
			case '--stage':
				stage = value
				index += 1
				break
			default:
				return fail(`unknown option: ${flag ?? ''}`)
		}
	}

	if (role === undefined) return fail('--role is required')

	if (stage === undefined || stage === '') return fail('--stage is required')

	return {role, port: parseInteger(port, '--port'), stage}
}

const options = parseOptions(process.argv.slice(2))
const root = process.cwd()
const portVariable = options.role === 'agent' ? 'AGENT_DEV_PORT' : 'DEV_PORT'

const idleMs = (): number => {
	const raw = process.env['AGENT_DEV_IDLE_MS']

	if (raw === undefined || raw.trim() === '') return DEFAULT_IDLE_MS

	const parsed = Number(raw)

	return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_IDLE_MS
}

const spawnEnvironment = {
	...process.env,
	DEV_ROLE: options.role,
	[portVariable]: String(options.port),
}

const child = spawn(
	'sh',
	[
		'tools/pkg-scripts/alchemy.sh',
		'dev',
		'--stage',
		options.stage,
		...(options.role === 'agent' ? ['--no-input'] : []),
	],
	{
		cwd: root,
		env: spawnEnvironment,
		stdio: ['inherit', 'pipe', 'pipe'],
		detached: true,
	},
)

let proxyServers: Array<ReturnType<typeof createServer>> = []
let targetPort: number | undefined
let idleTimer: ReturnType<typeof setTimeout> | undefined
let watcher: ReturnType<typeof watch> | undefined
let shuttingDown = false

function shutdown(code = 0): void {
	if (shuttingDown) return
	shuttingDown = true

	if (idleTimer !== undefined) clearTimeout(idleTimer)
	watcher?.close()

	for (const server of proxyServers) {
		if (server.listening) server.close()
	}

	proxyServers = []

	const pid = child.pid

	if (pid === undefined || child.exitCode !== null || child.signalCode !== null) {
		process.exit(code)
	}

	try {
		process.kill(-pid, 'SIGTERM')
	} catch {
		child.kill('SIGTERM')
	}

	const forceTimer = setTimeout(() => {
		try {
			process.kill(-pid, 'SIGKILL')
		} catch {
			// Already gone.
		}
	}, SHUTDOWN_TIMEOUT_MS)

	forceTimer.unref()

	child.once('exit', () => {
		clearTimeout(forceTimer)
		process.exit(code)
	})

	// The child handle keeps the loop alive until `exit`; this bound only covers
	// a kill that reports success while the process group refuses to die.
	setTimeout(() => process.exit(code), SHUTDOWN_TIMEOUT_MS + 1_000).unref()
}

function resetIdle(): void {
	if (options.role !== 'agent') return

	if (idleTimer !== undefined) clearTimeout(idleTimer)

	idleTimer = setTimeout(() => {
		console.error(`agent dev server idle for ${idleMs()}ms — shutting down`)
		shutdown()
	}, idleMs())

	idleTimer.unref()
}

function handleClient(client: Socket): void {
	if (targetPort === undefined) {
		client.destroy()

		return
	}

	const upstream = connect({host: '127.0.0.1', port: targetPort})

	upstream.on('error', () => client.destroy())
	client.on('error', () => upstream.destroy())

	// Inspect each connection's opening request headers once: WebSocket
	// upgrades (HMR) and non-HTTP probes never reset the idle timer, while
	// every data chunk after a normal HTTP request does, including later
	// keep-alive requests on the same connection.
	let checkedRequest = false
	let httpClient = false
	let websocket = false
	let header = ''

	client.on('data', (chunk: Buffer) => {
		if (websocket) return

		if (!checkedRequest) {
			header += chunk.toString('latin1')
			const end = header.indexOf('\r\n\r\n')

			if (end === -1) {
				if (header.length <= 16 * 1024) return

				header = ''
				checkedRequest = true

				return
			}

			const head = header.slice(0, end)
			header = ''
			checkedRequest = true

			if (/\r\nupgrade:\s*websocket\b/iu.test(head)) {
				websocket = true

				return
			}

			httpClient = /^[A-Z]+ \S+ HTTP\/1\.[01](?:\r\n|$)/u.test(head)

			if (!httpClient) return
		}

		// Skip non-HTTP probes, whose connections would otherwise reset the timer
		// after the first chunk.
		if (httpClient) resetIdle()
	})

	client.pipe(upstream)
	upstream.pipe(client)
}

function bindProxy(host: string, required: boolean): void {
	const server = createServer(handleClient)

	server.on('error', (error: NodeJS.ErrnoException) => {
		const code = error.code
		const label = host.includes(':') ? `[${host}]` : host

		if (!required && code !== 'EADDRINUSE') {
			console.error(
				`WARN could not listen on ${label}:${options.port} (${error.message}); continuing on 127.0.0.1`,
			)

			return
		}

		console.error(`FAIL could not listen on ${label}:${options.port}: ${error.message}`)
		shutdown(1)
	})

	proxyServers.push(server)
	server.listen(options.port, host, () => {
		if (!required) return

		resetIdle()

		if (options.role === 'agent') {
			watcher = watch(join(root, 'src'), {recursive: true}, () => resetIdle())
		}
	})
}

// oxlint-disable-next-line eslint/no-control-regex -- ANSI SGR color sequences
const stripAnsi = (text: string): string => text.replace(/\u001B\[[0-9;]*m/gu, '')

const readyPattern = /ready at\s*(https?:\/\/\S+)/u
const startedPattern = /Started .*?→\s*(https?:\/\/\S+)/u
let healthTimer: ReturnType<typeof setTimeout> | undefined
let proxyTimer: ReturnType<typeof setTimeout> | undefined

function beginForwarding(url: string): void {
	try {
		const target = new URL(url)
		const port = Number(target.port)

		if (!Number.isInteger(port) || port < 1 || port > 65535) return

		if (healthTimer !== undefined) clearTimeout(healthTimer)

		if (proxyTimer !== undefined) clearTimeout(proxyTimer)

		if (targetPort === port) return

		const first = targetPort === undefined
		targetPort = port

		console.error(
			first
				? `dev server ready at ${url}; forwarding :${options.port} -> 127.0.0.1:${port}`
				: `dev server moved to ${url}; retargeting :${options.port} -> 127.0.0.1:${port}`,
		)

		if (!first) return

		// Loopback only: the forwarder is the public dev entry point and must not be
		// reachable from the LAN. Bind both loopback families because printed URLs
		// use localhost, which may resolve to ::1 first.
		bindProxy('127.0.0.1', true)
		bindProxy('::1', false)
	} catch {
		// Not a URL we can forward; keep reading.
	}
}

function onLine(line: string): void {
	process.stdout.write(`${line}\n`)

	const text = stripAnsi(line)
	const ready = readyPattern.exec(text)?.[1]

	if (ready !== undefined) {
		beginForwarding(ready)

		return
	}

	const started = startedPattern.exec(text)?.[1]

	// "Started" precedes "ready at" by milliseconds. Wait for ready; fall back
	// after a short beat so a changed log format does not leave dev deadlocked.
	if (started !== undefined && proxyTimer === undefined) {
		proxyTimer = setTimeout(() => beginForwarding(started), 2000)
		proxyTimer.unref()
	}
}

const pipeLines = (stream: NodeJS.ReadableStream | null, write: (text: string) => void) => {
	if (stream === null) return

	let buffer = ''

	stream.on('data', (chunk: Buffer) => {
		buffer += chunk.toString('utf8')
		const lines = buffer.split('\n')
		buffer = lines.pop() ?? ''

		for (const line of lines) {
			write(line)
		}
	})

	stream.on('end', () => {
		if (buffer !== '') {
			write(buffer)
		}
	})
}

pipeLines(child.stdout, onLine)

pipeLines(child.stderr, (line) => process.stderr.write(`${line}\n`))

healthTimer = setTimeout(() => {
	console.error('FAIL alchemy dev did not print a server URL in time')
	shutdown(1)
}, HEALTH_TIMEOUT_MS)

child.on('exit', (code) => {
	clearTimeout(healthTimer)
	shutdown(code ?? 1)
})

process.on('SIGINT', () => shutdown(130))

process.on('SIGTERM', () => shutdown(143))

// Closing the terminal sends SIGHUP to this process only; the detached child
// is in its own process group and would survive the hangup.
process.on('SIGHUP', () => shutdown(129))

// Synchronous backstop for a crash, where the graceful path above cannot run.
process.on('exit', () => {
	const pid = child.pid

	if (shuttingDown || pid === undefined) return

	try {
		process.kill(-pid, 'SIGTERM')
	} catch {
		// Already gone.
	}
})
