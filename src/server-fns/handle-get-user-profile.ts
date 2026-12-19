import {dbLayer} from '#/db/index.ts'
import {authLayer} from '#/db/ops/auth/_auth-layer.ts'
import {getUserProfile} from '#/db/ops/auth/users/get-user-profile.ts'
import {runOp} from '#/middleware/_run-op.server.ts'

import {createAuthenticatedServerFn} from './_create-server-fn.ts'

export const handleGetUserProfile = createAuthenticatedServerFn({method: 'GET'}).handler(
	async ({
		context: {
			auth: {userId},
			ipAddress,
		},
	}) => {
		return await runOp({
			op: getUserProfile,
			data: {userId, ipAddress},
			layers: [authLayer, dbLayer],
		})
	},
)
