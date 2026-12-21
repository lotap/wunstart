import {Config, ConfigProvider, Context, Effect, Layer, Redacted} from 'effect'

import {parseTokenSecretRing, tokenSecretEntries} from '#/lib/token-secrets.ts'

type ParsedSecrets = {
	readonly secretsEntries: [keyId: string, secret: Redacted.Redacted][]
	readonly secretsMap: Map<string, Redacted.Redacted>
}

function parseSecrets(secretRingJson: string) {
	const parsed = parseTokenSecretRing(secretRingJson)

	if (!parsed.ok)
		/** Misconfigured secrets should prevent the app from starting */
		return Effect.fail(
			new Config.ConfigError(new ConfigProvider.SourceError({message: parsed.message})),
		)

	const secretsEntries: [string, Redacted.Redacted][] = []
	const secretsMap = new Map<string, Redacted.Redacted>()

	for (const {kid, secret} of tokenSecretEntries(parsed.ring)) {
		const redacted = Redacted.make(secret)
		secretsEntries.push([kid, redacted])
		secretsMap.set(kid, redacted)
	}

	return Effect.succeed({secretsEntries, secretsMap})
}

function createTokenSecretsConfig<Tag extends string>(tag: Tag, envVar: string) {
	class ConfigService extends Context.Service<ConfigService, ParsedSecrets>()(tag) {
		static readonly layer = Layer.effect(
			this,
			Config.Redacted(envVar).pipe(
				Config.mapEffect((secrets) => parseSecrets(Redacted.value(secrets))),
			),
		)
	}

	return ConfigService
}

export const AccessTokenSecretsConfig = createTokenSecretsConfig(
	'AccessTokenSecretsConfig',
	'ACCESS_TOKEN_SECRETS',
)

export const AnonTokenSecretsConfig = createTokenSecretsConfig(
	'AnonTokenSecretsConfig',
	'ANON_TOKEN_SECRETS',
)

export const RefreshTokenSecretsConfig = createTokenSecretsConfig(
	'RefreshTokenSecretsConfig',
	'REFRESH_TOKEN_SECRETS',
)

export const RefreshGraceTokenSecretsConfig = createTokenSecretsConfig(
	'RefreshGraceTokenSecretsConfig',
	'REFRESH_GRACE_TOKEN_SECRETS',
)

/** Single HMAC-SHA-256 key for pre-auth AuthHasher Durable Object shard names. */
export class HasherShardSecretConfig extends Context.Service<
	HasherShardSecretConfig,
	Redacted.Redacted
>()('HasherShardSecretConfig') {
	static readonly layer = Layer.effect(this, Config.Redacted('HASHER_SHARD_SECRET'))
}

export const authLayer = Layer.mergeAll(
	AccessTokenSecretsConfig.layer,
	AnonTokenSecretsConfig.layer,
	RefreshTokenSecretsConfig.layer,
	RefreshGraceTokenSecretsConfig.layer,
	HasherShardSecretConfig.layer,
)
