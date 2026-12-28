import type { GenerationPreferences } from '@limid/contracts'
import type { ChatGateway } from '@limid/core'
import type { ModelCapabilitiesV1, PreferenceWarning } from '@limid/model-capabilities'
import { createAnthropicMessagesGateway } from '@limid/provider-clients/anthropic-messages'
import { createGeminiGateway } from '@limid/provider-clients/gemini'
import { createOpenAIChatGateway } from '@limid/provider-clients/openai-chat'
import { createOpenAIResponsesGateway } from '@limid/provider-clients/openai-responses'
import type { FetchLike } from '@limid/provider-clients/shared'
import type { ResolvedProvider } from './resolve-provider'

export interface CreateChatGatewayInput {
    resolved: ResolvedProvider
    capabilities: ModelCapabilitiesV1
    preferences: GenerationPreferences
    fetch: FetchLike
    onCompiled?: (result: { warnings: PreferenceWarning[]; effectivePreferences: GenerationPreferences }) => void
    onWarnings?: (warnings: PreferenceWarning[]) => void
    onTruncated?: () => void
}

/**
 * The only place in the worker that branches on protocol. Every adapter implements the same Core port, so
 * the translation port handler never learns which one it got.
 */
export function createChatGateway(input: CreateChatGatewayInput): ChatGateway {
    const { resolved } = input
    const common = {
        fetch: input.fetch,
        baseUrl: resolved.baseUrl,
        apiKey: resolved.provider.apiKey,
        model: resolved.model.id,
        capabilities: input.capabilities,
        preferences: input.preferences,
        ...(input.onCompiled ? { onCompiled: input.onCompiled } : {}),
        ...(input.onWarnings ? { onWarnings: input.onWarnings } : {}),
        ...(input.onTruncated ? { onTruncated: input.onTruncated } : {}),
    }
    switch (resolved.dialect.protocol) {
        case 'openai-chat':
            return createOpenAIChatGateway({ ...common, dialect: resolved.dialect.dialect })
        case 'openai-responses':
            return createOpenAIResponsesGateway({ ...common, dialect: resolved.dialect.dialect })
        case 'anthropic-messages':
            return createAnthropicMessagesGateway({ ...common, dialect: resolved.dialect.dialect })
        case 'gemini-generate-content':
            return createGeminiGateway({ ...common, dialect: resolved.dialect.dialect })
    }
}
