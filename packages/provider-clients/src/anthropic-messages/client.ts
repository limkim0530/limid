import type { GenerationPreferences } from '@limid/contracts'
import type { AbortSignalLike, ChatEvent, ChatGateway, ChatRequest } from '@limid/core'
import type { ModelCapabilitiesV1, PreferenceWarning } from '@limid/model-capabilities'
import type { FetchLike } from '../fetch-like'
import { mapHttpError } from '../shared/http-errors'
import { streamRequest } from '../shared/stream-request'
import { compileAnthropicMessagesRequest } from './compile-request'
import type { AnthropicMessagesDialect } from './dialects'
import { parseAnthropicMessagesStream } from './parse-stream'

export interface AnthropicMessagesGatewayOptions {
    fetch: FetchLike
    dialect: AnthropicMessagesDialect
    /** Normalised base URL (see normalizeBaseUrl). */
    baseUrl: URL
    apiKey: string
    model: string
    capabilities: ModelCapabilitiesV1
    preferences: GenerationPreferences
    onWarnings?: (warnings: PreferenceWarning[]) => void
    onCompiled?: (result: { warnings: PreferenceWarning[]; effectivePreferences: GenerationPreferences }) => void
    /** Provider hit its output limit; the stream still completes. */
    onTruncated?: (() => void) | undefined
}

/** Protocol adapter for the Anthropic Messages API; implements the Core ChatGateway port. */
export function createAnthropicMessagesGateway(options: AnthropicMessagesGatewayOptions): ChatGateway {
    return {
        stream: (request, signal) => streamChat(options, request, signal),
    }
}

async function* streamChat(options: AnthropicMessagesGatewayOptions, request: ChatRequest, signal: AbortSignalLike): AsyncGenerator<ChatEvent> {
    const compiled = compileAnthropicMessagesRequest({
        model: options.model,
        messages: request.messages,
        preferences: options.preferences,
        capabilities: options.capabilities,
    })
    if (compiled.warnings.length > 0) {
        options.onWarnings?.(compiled.warnings)
    }
    options.onCompiled?.(compiled)

    yield* streamRequest({
        fetch: options.fetch,
        url: options.dialect.endpoint(options.baseUrl),
        headers: options.dialect.headers(options.apiKey),
        body: compiled.body,
        signal,
        onTruncated: options.onTruncated,
        // Anthropic error bodies share the `error.type` shape the default hint reader understands.
        mapError: (status, text, headers) => mapHttpError(status, text, headers),
        parse: parseAnthropicMessagesStream,
    })
}
