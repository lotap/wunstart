import {Effect} from 'effect'

import {RESTORE_CODE_LENGTH} from '#/db/models/user-restore-grants/consts.ts'
import {hashTarget} from '#/db/ops/auth/_hashing.ts'
import {generateNumericCode} from '#/db/ops/auth/_numeric-code.ts'

/** A fresh restore code and the hash stored for it; both come from the same draw. */
export const generateRestoreCode = Effect.fn('generateRestoreCode')(function* () {
	const code = generateNumericCode(RESTORE_CODE_LENGTH)

	return {code, codeHash: yield* hashTarget(code)}
})
