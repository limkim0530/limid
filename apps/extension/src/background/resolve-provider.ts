import { isApiKeyMissing, type ProviderModel, type ProviderSettings, type Settings } from '@limid/contracts'
import { TranslationError } from '@limid/core'
import { getAnthropicMessagesDialect, type AnthropicMessagesDialect } from '@limid/provider-clients/anthropic-messages'
import { getGeminiDialect, type GeminiDialect } from '@limid/provider-clients/gemini'
import { getOpenAIChatDialect, type OpenAIChatDialect } from '@limid/provider-clients/openai-chat'
import { getOpenAIResponsesDialect, type OpenAIResponsesDialect } from '@limid/provider-clients/openai-responses'
import { normalizeBaseUrl } from '@limid/provider-clients/shared'

/** Protocol-tagged dialect so callers switch once and get the right client types. */
export type ResolvedDialect =
    | { protocol: 'openai-chat'; dialect: OpenAIChatDialect }
    | { protocol: 'openai-responses'; dialect: OpenAIResponsesDialect }
    | { protocol: 'anthropic-messages'; dialect: AnthropicMessagesDialect }
    | { protocol: 'gemini-generate-content'; dialect: GeminiDialect }

export interface ResolvedProvider {
    provider: ProviderSettings
    model: ProviderModel
    baseUrl: URL
    originPattern: string
    protocol: ResolvedDialect['protocol']
    dialect: ResolvedDialect
}

/**
 * Pick the provider a request should use, from trusted settings only, and
 * derive its endpoint origin. The client message may name a providerId but
 * never a URL.
 */
export function resolveProvider(settings: Settings, providerId?: string, modelId?: string): ResolvedProvider {
    const id = providerId ?? settings.defaultProviderId
    const provider = id === undefined ? undefined : settings.providers.find((p) => p.id === id)
    if (!provider) {
        throw new TranslationError(
            'CONFIG_INVALID',
            providerId === undefined ? 'No translation provider is configured yet.' : 'The selected provider no longer exists.',
            { reason: providerId === undefined ? 'provider-missing' : 'provider-gone' }
        )
    }
    if (isApiKeyMissing(provider)) {
        throw new TranslationError('CONFIG_INVALID', `Provider "${provider.name}" has no API key.`, { reason: 'api-key-missing' })
    }
    const normalized = normalizeBaseUrl(provider.baseUrl)
    const model = provider.models.find((item) => item.id === (modelId ?? provider.defaultModelId))
    if (!model) throw new TranslationError('CONFIG_INVALID', 'The selected model no longer exists. Choose a configured model.', { reason: 'model-gone' })
    return {
        provider,
        model,
        baseUrl: normalized.url,
        originPattern: normalized.originPattern,
        protocol: provider.protocol,
        dialect: resolveDialect(provider),
    }
}

function resolveDialect(provider: ProviderSettings): ResolvedDialect {
    switch (provider.protocol) {
        case 'openai-chat':
            return { protocol: 'openai-chat', dialect: getOpenAIChatDialect(provider.dialect) }
        case 'openai-responses':
            return { protocol: 'openai-responses', dialect: getOpenAIResponsesDialect(provider.dialect) }
        case 'anthropic-messages':
            return { protocol: 'anthropic-messages', dialect: getAnthropicMessagesDialect(provider.dialect) }
        case 'gemini-generate-content':
            return { protocol: 'gemini-generate-content', dialect: getGeminiDialect(provider.dialect) }
    }
}
