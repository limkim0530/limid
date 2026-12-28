import { type ChatEvent, type TokenUsage, TranslationError } from '@limid/core'
import { CONTENT_BLOCKED_MESSAGE } from '../shared/http-errors'
import { parseSseStream } from '../shared/parse-sse'
import { stoppedEarlyError } from '../shared/stop-reason'

interface ResponsesStreamFrame {
    type?: unknown
    delta?: unknown
    response?: {
        status?: unknown
        incomplete_details?: { reason?: unknown } | null
        usage?: { input_tokens?: unknown; output_tokens?: unknown } | null
        error?: { code?: unknown; message?: unknown } | null
    }
    /** Top-level `error` event: `{ type: 'error', code, message, param, sequence_number }`. */
    code?: unknown
    error?: { code?: unknown; message?: unknown }
}

/**
 * Turn an OpenAI Responses SSE body into ChatEvents.
 *
 * Every frame's `event:` name equals `data.type`; `data.type` wins, the event
 * name is the fallback (as in the Anthropic parser). `sequence_number`,
 * `item_id`, `output_index`, `content_index`, `obfuscation` and `logprobs`
 * are ignored. Reading stops after the first terminal event.
 *
 * - `response.output_text.delta` -> delta;
 * - `response.completed` -> completed with `response.usage`;
 * - `response.incomplete` -> `max_output_tokens` completes as truncated,
 *   `content_filter` is CONTENT_BLOCKED, anything else is an interruption;
 * - `response.refusal.delta` -> CONTENT_BLOCKED at once (the model answers with
 *   a refusal block; there will be no more text);
 * - `response.failed` and the top-level `error` event map by their code;
 * - reasoning, annotation, item and part events are ignored;
 * - no terminal event before EOF (or a proxy's `[DONE]`) is STREAM_INTERRUPTED.
 */
export async function* parseOpenAIResponsesStream(body: ReadableStream<Uint8Array>): AsyncGenerator<ChatEvent, void, undefined> {
    let terminal: 'completed' | 'truncated' | undefined
    let usage: TokenUsage | undefined

    for await (const event of parseSseStream(body)) {
        const data = event.data.trim()
        if (data.length === 0) {
            continue
        }
        if (data === '[DONE]') {
            // Not part of the Responses format; a compatible proxy may append it. Treat it as end of stream.
            break
        }
        let frame: ResponsesStreamFrame
        try {
            frame = JSON.parse(data) as ResponsesStreamFrame
        } catch {
            throw new TranslationError('STREAM_INTERRUPTED', 'The provider sent a malformed stream frame.', { reason: 'stream-parse' })
        }
        const type = typeof frame.type === 'string' ? frame.type : event.event
        switch (type) {
            case 'response.output_text.delta':
                if (typeof frame.delta === 'string' && frame.delta.length > 0) {
                    yield { type: 'delta', text: frame.delta }
                }
                break
            case 'response.completed':
                usage = readUsage(frame.response?.usage) ?? usage
                terminal = 'completed'
                break
            case 'response.incomplete': {
                usage = readUsage(frame.response?.usage) ?? usage
                const reason = frame.response?.incomplete_details?.reason
                if (reason === 'max_output_tokens') {
                    terminal = 'truncated'
                    break
                }
                if (reason === 'content_filter') {
                    throw new TranslationError('CONTENT_BLOCKED', CONTENT_BLOCKED_MESSAGE)
                }
                // `max_messages`, `steered`, a missing reason or a future one: the answer is not complete.
                throw stoppedEarlyError(reason)
            }
            case 'response.refusal.delta':
                throw new TranslationError('CONTENT_BLOCKED', CONTENT_BLOCKED_MESSAGE)
            case 'response.failed':
                throw streamError(frame.response?.error?.code)
            case 'error':
                throw streamError(frame.code ?? frame.error?.code)
            default:
                // response.created / in_progress / output_item.* / content_part.* / output_text.done /
                // refusal.done / reasoning_* / output_text.annotation.added and unknown types.
                break
        }
        if (terminal !== undefined) {
            break
        }
    }

    if (terminal === undefined) {
        throw new TranslationError('STREAM_INTERRUPTED', 'The provider closed the stream before finishing.', { reason: 'stream-closed' })
    }
    yield { type: 'completed', ...(usage ? { usage } : {}), ...(terminal === 'truncated' ? { truncated: true } : {}) }
}

/** `response.failed` and `error` events map by their code; the free-form message never enters a TranslationError. */
function streamError(code: unknown): TranslationError {
    const hint = typeof code === 'string' && code.length > 0 ? code : undefined
    if (hint === 'rate_limit_exceeded') {
        return new TranslationError('RATE_LIMITED', 'The provider is rate limiting requests.', { retryable: true })
    }
    if (hint === 'invalid_prompt') {
        // OpenAI reports a prompt blocked by its usage policies under this code.
        return new TranslationError('CONTENT_BLOCKED', CONTENT_BLOCKED_MESSAGE)
    }
    return new TranslationError(
        'PROVIDER_UNAVAILABLE',
        hint ? `The provider reported an error during streaming (${hint}).` : 'The provider reported an error during streaming.',
        { retryable: true, reason: 'stream-error' }
    )
}

/** `output_tokens` includes reasoning tokens, matching the Chat Completions `completion_tokens` figure. */
function readUsage(raw: { input_tokens?: unknown; output_tokens?: unknown } | null | undefined): TokenUsage | undefined {
    if (!raw) return undefined
    const usage: TokenUsage = {}
    if (typeof raw.input_tokens === 'number') usage.inputTokens = raw.input_tokens
    if (typeof raw.output_tokens === 'number') usage.outputTokens = raw.output_tokens
    return usage.inputTokens === undefined && usage.outputTokens === undefined ? undefined : usage
}
