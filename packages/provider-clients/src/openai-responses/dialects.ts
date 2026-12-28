import type { ProviderDialectId } from '@limid/contracts'
import { joinPath } from '../shared/normalize-base-url'
import { getDialectPreset } from '../shared/presets'

/**
 * Dialects for the OpenAI Responses protocol. Like `openai-chat`, the client
 * only appends the operation segment (`responses`) to the base URL the user
 * pasted from the vendor's SDK instructions; it never infers `/v1`. The
 * official endpoint and every compatible one (DeepSeek, DashScope, proxies)
 * authenticate with `Authorization: Bearer`; Azure OpenAI's v1 surface uses
 * `api-key`. There is no third authentication scheme, hence no `custom-bearer`.
 */
export interface OpenAIResponsesDialect {
    id: ProviderDialectId
    /** Human-readable label for Options. */
    label: string
    /** `{base}/responses`. */
    endpoint(baseUrl: URL): URL
    headers(apiKey: string): Record<string, string>
    /** Default base URL offered by Options; empty when the user must supply the endpoint. */
    defaultBaseUrl: string
}

function responsesEndpoint(baseUrl: URL): URL {
    return joinPath(baseUrl, 'responses')
}

export const OPENAI_RESPONSES_STANDARD_DIALECT: OpenAIResponsesDialect = {
    id: 'standard',
    label: getDialectPreset('openai-responses', 'standard').label,
    endpoint: responsesEndpoint,
    headers: (apiKey) => ({ Authorization: `Bearer ${apiKey}` }),
    defaultBaseUrl: getDialectPreset('openai-responses', 'standard').defaultBaseUrl,
}

/** Azure OpenAI v1 API: `https://{resource}.openai.azure.com/openai/v1`, `api-key` header, deployment name sent as `model`. */
export const OPENAI_RESPONSES_AZURE_DIALECT: OpenAIResponsesDialect = {
    id: 'azure',
    label: getDialectPreset('openai-responses', 'azure').label,
    endpoint: responsesEndpoint,
    headers: (apiKey) => ({ 'api-key': apiKey }),
    defaultBaseUrl: '',
}

/** DeepSeek, DashScope compatible mode and any Responses-compatible proxy; an empty key sends no header. */
export const OPENAI_RESPONSES_CUSTOM_DIALECT: OpenAIResponsesDialect = {
    id: 'custom',
    label: getDialectPreset('openai-responses', 'custom').label,
    endpoint: responsesEndpoint,
    headers: (apiKey) => (apiKey.length > 0 ? { Authorization: `Bearer ${apiKey}` } : {}),
    defaultBaseUrl: '',
}

/** Only the dialects `PROTOCOL_DIALECTS['openai-responses']` lists; settings validation never lets another id through, so the fallback is a type-level safety net. */
const DIALECTS: Partial<Record<ProviderDialectId, OpenAIResponsesDialect>> = {
    standard: OPENAI_RESPONSES_STANDARD_DIALECT,
    azure: OPENAI_RESPONSES_AZURE_DIALECT,
    custom: OPENAI_RESPONSES_CUSTOM_DIALECT,
}

export function getOpenAIResponsesDialect(id: ProviderDialectId): OpenAIResponsesDialect {
    return DIALECTS[id] ?? OPENAI_RESPONSES_STANDARD_DIALECT
}
