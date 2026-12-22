import {Schema} from 'effect'

import {Argon2Hash, DateValue} from '#/db/helpers/validators.ts'
import {Email} from '#/isomorphic/validators.ts'

/** Removal grant write: current address code, plus the anchor code when one was prepared. */
export const OpenRemovalGrants = Schema.Struct({
	usersArchiveId: Schema.BigInt,
	currentEmail: Email,
	currentCodeHash: Argon2Hash,
	anchorCodeHash: Schema.NullOr(Argon2Hash),
	evaluatedAt: DateValue,
})
