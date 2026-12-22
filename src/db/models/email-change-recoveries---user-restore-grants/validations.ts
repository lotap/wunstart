import {Schema} from 'effect'

/** Removed-User archive id selecting a restore grant group. */
export const ByUsersArchiveId = Schema.Struct({
	usersArchiveId: Schema.BigInt,
})
