import type { ProviderDialectId } from '@limid/contracts'
import { endsWithSegment, joinPath } from '../shared/normalize-base-url'
import { getDialectPreset } from '../shared/presets'

/**
 * Dialects for the Gemini GenerateContent protocol. The model id lives in the
 * path; the key travels in `x-goog-api-key`, never in the query string.
 */
export interface GeminiDialect {
    id: ProviderDialectId
    label: string
    /** `{base}/v1beta/models/{model}:streamGenerateContent?alt=sse`; keeps an existing `/v1beta` or `/v1` segment. */
    endpoint(baseUrl: URL, model: string): URL
    headers(apiKey: string): Record<string, string>
    defaultBaseUrl: string
}

function streamEndpoint(baseUrl: URL, model: string): URL {
    const versioned = endsWithSegment(baseUrl, ['v1beta', 'v1'])
    const url = joinPath(baseUrl, `${versioned ? '' : 'v1beta/'}models/${encodeURIComponent(model.trim())}:streamGenerateContent`)
    url.searchParams.set('alt', 'sse')
    return url
}

function geminiHeaders(apiKey: string): Record<string, string> {
    return apiKey.length > 0 ? { 'x-goog-api-key': apiKey } : {}
}

export const GEMINI_STANDARD_DIALECT: GeminiDialect = {
    id: 'standard',
    label: getDialectPreset('gemini-generate-content', 'standard').label,
    endpoint: streamEndpoint,
    headers: geminiHeaders,
    defaultBaseUrl: getDialectPreset('gemini-generate-content', 'standard').defaultBaseUrl,
}

export const GEMINI_CUSTOM_DIALECT: GeminiDialect = {
    id: 'custom',
    label: getDialectPreset('gemini-generate-content', 'custom').label,
    endpoint: streamEndpoint,
    headers: geminiHeaders,
    defaultBaseUrl: '',
}

export function getGeminiDialect(id: ProviderDialectId): GeminiDialect {
    return id === 'custom' ? GEMINI_CUSTOM_DIALECT : GEMINI_STANDARD_DIALECT
}
