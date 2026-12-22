import {createSelectSchema} from 'drizzle-orm/effect-schema'
import {Schema, Struct} from 'effect'

import type {RefinementsFor} from '#/db/helpers/types.ts'
import {activeTable as users} from '#/db/models/users/schemas.ts'
import {Email} from '#/isomorphic/validators.ts'

const overrides = {email: Email} satisfies RefinementsFor<typeof users>

const usersSelectPrimitive = createSelectSchema(users, overrides)

/// SELECT ///

/**
 * User lookup by email plus the request network key from `ipNetwork`; Postgres
 * casts the network string to `cidr` in the trusted-source lookup.
 */
export const ByUserEmailAndTrustedNetwork = usersSelectPrimitive
	.mapFields(Struct.pick(['email']))
	.mapFields(Struct.assign({network: Schema.String}))
