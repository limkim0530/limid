import type { ProviderDialectId } from '@limid/contracts'
import { joinPath } from '../shared/normalize-base-url'
import { getDialectPreset } from '../shared/presets'

/**
 * Provider dialect: address, authentication and the handful of field-spelling
 * differences that sit *below* model capabilities. A dialect never decides
 * whether a model supports reasoning; that is the capability profile's job.
 */
export interface OpenAIChatDialect {
    id: ProviderDialectId
    /** Human-readable label for Options. */
    label: string
    /** Build the chat completions endpoint from a normalised base URL. */
    endpoint(baseUrl: URL, model: string): URL
    headers(apiKey: string): Record<string, string>
    /**
     * OpenAI deprecated `max_tokens` in favour of `max_completion_tokens`, but
     * most compatible servers only understand the former.
     */
    maxOutputTokensField: 'max_tokens' | 'max_completion_tokens'
    /** Whether the dialect accepts `stream_options: { include_usage: true }`. */
    supportsStreamUsage: boolean
    /** Default base URL offered by Options; empty for custom. */
    defaultBaseUrl: string
}

export const STANDARD_DIALECT: OpenAIChatDialect = {
    id: 'standard',
    label: getDialectPreset('openai-chat', 'standard').label,
    endpoint: (baseUrl) => joinPath(baseUrl, 'chat/completions'),
    headers: (apiKey) => ({ Authorization: `Bearer ${apiKey}` }),
    maxOutputTokensField: 'max_completion_tokens',
    supportsStreamUsage: true,
    defaultBaseUrl: getDialectPreset('openai-chat', 'standard').defaultBaseUrl,
}

/**
 * Azure OpenAI v1 API surface: `<resource>.openai.azure.com/openai/v1`,
 * `api-key` header, deployment name sent as `model`.
 */
export const AZURE_DIALECT: OpenAIChatDialect = {
    id: 'azure',
    label: getDialectPreset('openai-chat', 'azure').label,
    endpoint: (baseUrl) => joinPath(baseUrl, 'chat/completions'),
    headers: (apiKey) => ({ 'api-key': apiKey }),
    maxOutputTokensField: 'max_completion_tokens',
    supportsStreamUsage: true,
    defaultBaseUrl: '',
}

/** Any OpenAI-compatible server (DeepSeek, Groq, Ollama, vLLM, proxies…). */
export const CUSTOM_DIALECT: OpenAIChatDialect = {
    id: 'custom',
    label: getDialectPreset('openai-chat', 'custom').label,
    endpoint: (baseUrl) => joinPath(baseUrl, 'chat/completions'),
    headers: (apiKey) => (apiKey.length > 0 ? { Authorization: `Bearer ${apiKey}` } : {}),
    maxOutputTokensField: 'max_tokens',
    supportsStreamUsage: true,
    defaultBaseUrl: '',
}

/** Only the dialects `PROTOCOL_DIALECTS['openai-chat']` lists; settings validation never lets another id through, so the fallback is a type-level safety net. */
const DIALECTS: Partial<Record<ProviderDialectId, OpenAIChatDialect>> = {
    standard: STANDARD_DIALECT,
    azure: AZURE_DIALECT,
    custom: CUSTOM_DIALECT,
}

export function getOpenAIChatDialect(id: ProviderDialectId): OpenAIChatDialect {
    return DIALECTS[id] ?? STANDARD_DIALECT
}
