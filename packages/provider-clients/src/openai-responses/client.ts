import type { GenerationPreferences } from '@limid/contracts'
import type { AbortSignalLike, ChatEvent, ChatGateway, ChatRequest } from '@limid/core'
import type { ModelCapabilitiesV1, PreferenceWarning } from '@limid/model-capabilities'
import type { FetchLike } from '../fetch-like'
import { mapHttpError } from '../shared/http-errors'
import { streamRequest } from '../shared/stream-request'
import { compileOpenAIResponsesRequest } from './compile-request'
import type { OpenAIResponsesDialect } from './dialects'
import { parseOpenAIResponsesStream } from './parse-stream'

export interface OpenAIResponsesGatewayOptions {
    fetch: FetchLike
    dialect: OpenAIResponsesDialect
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

/** Protocol adapter for the OpenAI Responses API; implements the Core ChatGateway port. */
export function createOpenAIResponsesGateway(options: OpenAIResponsesGatewayOptions): ChatGateway {
    return {
        stream: (request, signal) => streamChat(options, request, signal),
    }
}

async function* streamChat(options: OpenAIResponsesGatewayOptions, request: ChatRequest, signal: AbortSignalLike): AsyncGenerator<ChatEvent> {
    const compiled = compileOpenAIResponsesRequest({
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
        // Responses error bodies share the Chat Completions shape (`error.type` / `error.code` / `error.param`).
        mapError: (status, text, headers) => mapHttpError(status, text, headers),
        parse: parseOpenAIResponsesStream,
    })
}
