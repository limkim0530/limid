import type { ProviderDialectId, ProviderProtocol } from '@limid/contracts'

/**
 * Protocol and dialect presets: pure data for Options and the dialect objects.
 * No client code lives here, so the Options page can import it without pulling
 * in stream parsers.
 */
export interface DialectPreset {
    id: ProviderDialectId
    label: string
    /** Offered by Options; empty when the user must supply the endpoint. */
    defaultBaseUrl: string
}

export interface ProtocolPreset {
    id: ProviderProtocol
    label: string
    dialects: readonly DialectPreset[]
    placeholderBaseUrl: string
    placeholderModel: string
}

export const PROTOCOL_PRESETS: Record<ProviderProtocol, ProtocolPreset> = {
    'openai-chat': {
        id: 'openai-chat',
        label: 'OpenAI Chat Completions',
        dialects: [
            { id: 'standard', label: 'OpenAI', defaultBaseUrl: 'https://api.openai.com/v1' },
            { id: 'azure', label: 'Azure OpenAI', defaultBaseUrl: '' },
            { id: 'custom', label: 'OpenAI-compatible endpoint', defaultBaseUrl: '' },
        ],
        placeholderBaseUrl: 'https://api.openai.com/v1',
        placeholderModel: 'gpt-4o-mini',
    },
    'openai-responses': {
        id: 'openai-responses',
        label: 'OpenAI Responses',
        dialects: [
            { id: 'standard', label: 'OpenAI', defaultBaseUrl: 'https://api.openai.com/v1' },
            { id: 'azure', label: 'Azure OpenAI', defaultBaseUrl: '' },
            { id: 'custom', label: 'Responses-compatible endpoint', defaultBaseUrl: '' },
        ],
        placeholderBaseUrl: 'https://api.openai.com/v1',
        placeholderModel: 'gpt-5.4',
    },
    'anthropic-messages': {
        id: 'anthropic-messages',
        label: 'Anthropic Messages',
        dialects: [
            { id: 'standard', label: 'Anthropic', defaultBaseUrl: 'https://api.anthropic.com' },
            { id: 'custom', label: 'Anthropic-compatible endpoint', defaultBaseUrl: '' },
            { id: 'custom-bearer', label: 'Anthropic-compatible endpoint (Bearer token)', defaultBaseUrl: '' },
        ],
        placeholderBaseUrl: 'https://api.anthropic.com',
        placeholderModel: 'claude-opus-5',
    },
    'gemini-generate-content': {
        id: 'gemini-generate-content',
        label: 'Google Gemini',
        dialects: [
            { id: 'standard', label: 'Google AI', defaultBaseUrl: 'https://generativelanguage.googleapis.com' },
            { id: 'custom', label: 'Gemini-compatible proxy', defaultBaseUrl: '' },
        ],
        placeholderBaseUrl: 'https://generativelanguage.googleapis.com',
        placeholderModel: 'gemini-3.8-flash',
    },
}

export const PROTOCOL_ORDER: readonly ProviderProtocol[] = ['openai-chat', 'openai-responses', 'anthropic-messages', 'gemini-generate-content']

export function getProtocolPreset(protocol: ProviderProtocol): ProtocolPreset {
    return PROTOCOL_PRESETS[protocol]
}

/** Falls back to the protocol's first dialect so transient invalid combinations in an editor never throw. */
export function getDialectPreset(protocol: ProviderProtocol, dialect: ProviderDialectId): DialectPreset {
    const preset = PROTOCOL_PRESETS[protocol]
    const match = preset.dialects.find((item) => item.id === dialect) ?? preset.dialects[0]
    if (!match) {
        throw new Error(`Protocol ${protocol} has no dialect presets`)
    }
    return match
}
