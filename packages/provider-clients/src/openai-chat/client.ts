import type { GenerationPreferences } from '@limid/contracts'
import type { ChatGateway, ChatRequest, AbortSignalLike, ChatEvent } from '@limid/core'
import type { ModelCapabilitiesV1, PreferenceWarning } from '@limid/model-capabilities'
import type { FetchLike } from '../fetch-like'
import { mapHttpError } from '../shared/http-errors'
import { streamRequest } from '../shared/stream-request'
import { compileOpenAIChatRequest } from './compile-request'
import type { OpenAIChatDialect } from './dialects'
import { parseOpenAIChatStream } from './parse-stream'

export interface OpenAIChatGatewayOptions {
    fetch: FetchLike
    dialect: OpenAIChatDialect
    /** Normalised base URL (see normalizeBaseUrl). */
    baseUrl: URL
    apiKey: string
    model: string
    capabilities: ModelCapabilitiesV1
    preferences: GenerationPreferences
    /** Receives compile warnings so the caller can log or surface them. */
    onWarnings?: (warnings: PreferenceWarning[]) => void
    onCompiled?: (result: { warnings: PreferenceWarning[]; effectivePreferences: GenerationPreferences }) => void
    /** Provider hit its output limit; the stream still completes. */
    onTruncated?: (() => void) | undefined
}

/**
 * Protocol adapter for OpenAI Chat Completions. Implements the Core
 * ChatGateway port; knows nothing about Chrome, storage or the UI.
 */
export function createOpenAIChatGateway(options: OpenAIChatGatewayOptions): ChatGateway {
    return {
        stream: (request, signal) => streamChat(options, request, signal),
    }
}

async function* streamChat(options: OpenAIChatGatewayOptions, request: ChatRequest, signal: AbortSignalLike): AsyncGenerator<ChatEvent> {
    const compiled = compileOpenAIChatRequest({
        model: options.model,
        messages: request.messages,
        preferences: options.preferences,
        capabilities: options.capabilities,
        dialect: options.dialect,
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
        mapError: (status, text, headers) => mapHttpError(status, text, headers),
        parse: parseOpenAIChatStream,
    })
}
