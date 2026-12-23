// Atomic file writes shared by the phase programs: a crash or ENOSPC
// mid-write must not leave a half-written committed file or .env.local.

import {randomBytes} from 'node:crypto'
import {
	closeSync,
	fchmodSync,
	openSync,
	readFileSync,
	renameSync,
	statSync,
	unlinkSync,
	writeFileSync,
} from 'node:fs'
import process from 'node:process'

import {fail} from './output.ts'

/** Random attempts before giving up on an exclusive temp-file name collision. */
const MAX_TEMP_FILE_ATTEMPTS = 5

const isTempNameTaken = (error: Error) => 'code' in error && error.code === 'EEXIST'

const failWrite = (path: string): never =>
	fail(`could not write ${path}`, 'is the disk full or read-only? free up space, then re-run')

/** Create a fresh exclusive temp file next to `path`, retrying random name collisions. */
const openExclusiveTemp = (path: string, mode: number | 'inherit') => {
	for (let attempt = 0; attempt < MAX_TEMP_FILE_ATTEMPTS; attempt += 1) {
		const tmpPath = `${path}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`

		try {
			return {fd: openSync(tmpPath, 'wx', mode === 'inherit' ? undefined : mode), tmpPath}
		} catch (error) {
			if (!(error instanceof Error && isTempNameTaken(error))) failWrite(path)
		}
	}

	return failWrite(path)
}

/**
 * Atomic tmp-write-rename. mode 'inherit' keeps the replaced file's mode
 * (committed project files); a number sets it (secrets: mode on creation,
 * so a fresh .env.local is never world-readable even briefly). The temp name
 * is random and opened exclusively, so concurrent runs never share a path and
 * a precreated symlink cannot redirect the write.
 */
export function writeFileAtomic(path: string, content: string, mode: number | 'inherit'): void {
	const {fd, tmpPath} = openExclusiveTemp(path, mode)

	try {
		writeFileSync(fd, content)

		try {
			fchmodSync(fd, mode === 'inherit' ? statSync(path).mode : mode)
		} catch {
			// New file or exotic FS: the creation mode stands.
		}

		closeSync(fd)
	} catch {
		try {
			closeSync(fd)
		} catch {
			// Best effort; the write error is the failure to report.
		}

		try {
			unlinkSync(tmpPath)
		} catch {
			// Best effort; a stale tmp file is gitignored litter.
		}

		failWrite(path)
	}

	try {
		renameSync(tmpPath, path)
	} catch {
		try {
			unlinkSync(tmpPath)
		} catch {
			// Best effort; stale tmp litter beats a half-written file.
		}

		failWrite(path)
	}
}

/** Write only when the content differs (timestamp stability): true when a write happened. */
export function writeFileIfChanged(path: string, content: string): boolean {
	let current: string | null

	try {
		current = readFileSync(path, 'utf8')
	} catch {
		current = null
	}

	if (current === content) {
		return false
	}

	writeFileAtomic(path, content, 'inherit')

	return true
}
