import type { GenerationPreferences } from '@limid/contracts'
import type { AbortSignalLike, ChatEvent, ChatGateway, ChatRequest } from '@limid/core'
import type { ModelCapabilitiesV1, PreferenceWarning } from '@limid/model-capabilities'
import type { FetchLike } from '../fetch-like'
import { streamRequest } from '../shared/stream-request'
import { compileGeminiRequest } from './compile-request'
import type { GeminiDialect } from './dialects'
import { mapGeminiHttpError, parseGeminiStream } from './parse-stream'

export interface GeminiGatewayOptions {
    fetch: FetchLike
    dialect: GeminiDialect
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

/** Protocol adapter for Gemini GenerateContent; implements the Core ChatGateway port. */
export function createGeminiGateway(options: GeminiGatewayOptions): ChatGateway {
    return {
        stream: (request, signal) => streamChat(options, request, signal),
    }
}

async function* streamChat(options: GeminiGatewayOptions, request: ChatRequest, signal: AbortSignalLike): AsyncGenerator<ChatEvent> {
    const streamDialect = options.dialect.id
    const compiled = compileGeminiRequest({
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
        url: options.dialect.endpoint(options.baseUrl, options.model),
        headers: options.dialect.headers(options.apiKey),
        body: compiled.body,
        signal,
        onTruncated: options.onTruncated,
        mapError: mapGeminiHttpError,
        parse: body => parseGeminiStream(body, streamDialect),
    })
}
