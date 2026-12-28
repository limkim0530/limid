import type { ProviderDialectId } from '@limid/contracts'
import { endsWithSegment, joinPath } from '../shared/normalize-base-url'
import { getDialectPreset } from '../shared/presets'

/** Anthropic Messages API version every request pins. */
export const ANTHROPIC_VERSION = '2023-06-01'

/**
 * Dialects for the Anthropic Messages protocol. All spell the endpoint the same way; `custom` covers
 * Anthropic-compatible gateways and allows an empty key for local proxies. `custom-bearer` is the same
 * gateway shape authenticating with `Authorization: Bearer` instead of `x-api-key`; no request ever carries
 * both headers.
 */
export interface AnthropicMessagesDialect {
    id: ProviderDialectId
    label: string
    /** `{base}/v1/messages`, or `{base}/messages` when the base already ends in `/v1`. */
    endpoint(baseUrl: URL): URL
    headers(apiKey: string): Record<string, string>
    defaultBaseUrl: string
}

function messagesEndpoint(baseUrl: URL): URL {
    return joinPath(baseUrl, endsWithSegment(baseUrl, ['v1']) ? 'messages' : 'v1/messages')
}

function anthropicHeaders(apiKey: string): Record<string, string> {
    return {
        ...(apiKey.length > 0 ? { 'x-api-key': apiKey } : {}),
        'anthropic-version': ANTHROPIC_VERSION,
    }
}

export const ANTHROPIC_STANDARD_DIALECT: AnthropicMessagesDialect = {
    id: 'standard',
    label: getDialectPreset('anthropic-messages', 'standard').label,
    endpoint: messagesEndpoint,
    headers: anthropicHeaders,
    defaultBaseUrl: getDialectPreset('anthropic-messages', 'standard').defaultBaseUrl,
}

export const ANTHROPIC_CUSTOM_DIALECT: AnthropicMessagesDialect = {
    id: 'custom',
    label: getDialectPreset('anthropic-messages', 'custom').label,
    endpoint: messagesEndpoint,
    headers: anthropicHeaders,
    defaultBaseUrl: '',
}

function anthropicBearerHeaders(apiKey: string): Record<string, string> {
    return {
        ...(apiKey.length > 0 ? { Authorization: `Bearer ${apiKey}` } : {}),
        'anthropic-version': ANTHROPIC_VERSION,
    }
}

export const ANTHROPIC_BEARER_DIALECT: AnthropicMessagesDialect = {
    id: 'custom-bearer',
    label: getDialectPreset('anthropic-messages', 'custom-bearer').label,
    endpoint: messagesEndpoint,
    headers: anthropicBearerHeaders,
    defaultBaseUrl: '',
}

export function getAnthropicMessagesDialect(id: ProviderDialectId): AnthropicMessagesDialect {
    if (id === 'custom') return ANTHROPIC_CUSTOM_DIALECT
    if (id === 'custom-bearer') return ANTHROPIC_BEARER_DIALECT
    return ANTHROPIC_STANDARD_DIALECT
}
