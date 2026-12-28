import { providerModelsDraftSchema, type ProviderModelsDraft } from '@limid/contracts/provider-models'
import { TranslationError } from '@limid/core'
import { getAnthropicMessagesDialect } from '../anthropic-messages/dialects'
import { getGeminiDialect } from '../gemini/dialects'
import { getOpenAIChatDialect } from '../openai-chat/dialects'
import { getOpenAIResponsesDialect } from '../openai-responses/dialects'
import { endsWithSegment, joinPath, normalizeBaseUrl } from '../shared/normalize-base-url'

export type ModelsFamily = 'openai' | 'anthropic' | 'gemini'

export function buildProviderModelsRequest(raw: ProviderModelsDraft) {
    const parsed = providerModelsDraftSchema.safeParse(raw)
    if (!parsed.success) throw new TranslationError('CONFIG_INVALID', 'The model list connection is invalid.', { reason: 'models-request-invalid' })
    const connection = parsed.data
    const { url: base, originPattern } = normalizeBaseUrl(connection.baseUrl)
    let family: ModelsFamily
    let path: string
    let headers: Record<string, string>
    switch (connection.protocol) {
        case 'openai-chat':
            family = 'openai'; path = 'models'; headers = getOpenAIChatDialect(connection.dialect).headers(connection.apiKey)
            break
        case 'openai-responses':
            family = 'openai'; path = 'models'; headers = getOpenAIResponsesDialect(connection.dialect).headers(connection.apiKey)
            break
        case 'anthropic-messages':
            family = 'anthropic'; path = endsWithSegment(base, ['v1']) ? 'models' : 'v1/models'
            headers = getAnthropicMessagesDialect(connection.dialect).headers(connection.apiKey)
            break
        case 'gemini-generate-content':
            family = 'gemini'; path = endsWithSegment(base, ['v1', 'v1beta']) ? 'models' : 'v1beta/models'
            headers = getGeminiDialect(connection.dialect).headers(connection.apiKey)
            break
    }
    return { url: joinPath(base, path), headers, family, originPattern, dialect: connection.dialect }
}

/** A new URL per page; an opaque cursor never becomes an endpoint. */
export function modelListPageUrl(base: URL, family: ModelsFamily, cursor?: string): URL {
    const url = new URL(base.toString())
    if (family === 'anthropic') {
        url.searchParams.set('limit', '100')
        if (cursor !== undefined) url.searchParams.set('after_id', cursor)
    } else if (family === 'gemini') {
        url.searchParams.set('pageSize', '100')
        if (cursor !== undefined) url.searchParams.set('pageToken', cursor)
    }
    return url
}
