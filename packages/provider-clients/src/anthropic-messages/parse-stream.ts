import { type ChatEvent, type TokenUsage, TranslationError } from '@limid/core'
import { CONTENT_BLOCKED_MESSAGE } from '../shared/http-errors'
import { parseSseStream } from '../shared/parse-sse'
import { stopOutcome, stoppedEarlyError } from '../shared/stop-reason'

interface AnthropicStreamFrame {
    type?: unknown
    message?: { usage?: { input_tokens?: unknown; output_tokens?: unknown } }
    index?: unknown
    content_block?: { type?: unknown }
    delta?: { type?: unknown; text?: unknown; stop_reason?: unknown }
    usage?: { input_tokens?: unknown; output_tokens?: unknown }
    error?: { type?: unknown; message?: unknown }
}

/** Anthropic stream error types that are worth an automatic retry. */
const RETRYABLE_STREAM_ERRORS = new Set(['overloaded_error', 'api_error', 'timeout_error'])

/**
 * Turn an Anthropic Messages SSE body into ChatEvents.
 *
 * - only `text_delta` deltas become text; thinking and signature deltas are dropped;
 * - `message_start` carries input usage, `message_delta` cumulative output usage
 *   and the stop reason; `message_stop` is the only normal termination;
 * - the stop reason decides how the answer ended (shared/stop-reason.ts); a
 *   gateway that leaves it out still completes on `message_stop`;
 * - `error` events map by their type; unknown event types are ignored.
 */
export async function* parseAnthropicMessagesStream(body: ReadableStream<Uint8Array>): AsyncGenerator<ChatEvent, void, undefined> {
    let stopped = false
    let stopReason: string | undefined
    const usage: TokenUsage = {}
    const textBlocks = new Set<number>()

    for await (const event of parseSseStream(body)) {
        const data = event.data.trim()
        if (data.length === 0) {
            continue
        }
        let frame: AnthropicStreamFrame
        try {
            frame = JSON.parse(data) as AnthropicStreamFrame
        } catch {
            throw new TranslationError('STREAM_INTERRUPTED', 'The provider sent a malformed stream frame.', { reason: 'stream-parse' })
        }
        const type = typeof frame.type === 'string' ? frame.type : event.event
        switch (type) {
            case 'message_start':
                readUsage(frame.message?.usage, usage)
                break
            case 'content_block_start':
                if (typeof frame.index === 'number' && frame.content_block?.type === 'text') {
                    textBlocks.add(frame.index)
                }
                break
            case 'content_block_delta': {
                const delta = frame.delta
                if (delta?.type === 'text_delta' && typeof delta.text === 'string' && delta.text.length > 0 && (typeof frame.index !== 'number' || textBlocks.has(frame.index))) {
                    yield { type: 'delta', text: delta.text }
                }
                break
            }
            case 'message_delta':
                if (typeof frame.delta?.stop_reason === 'string') {
                    stopReason = frame.delta.stop_reason
                }
                readUsage(frame.usage, usage)
                break
            case 'message_stop':
                stopped = true
                break
            case 'error': {
                const errorType = typeof frame.error?.type === 'string' ? frame.error.type : 'unknown'
                if (RETRYABLE_STREAM_ERRORS.has(errorType)) {
                    throw new TranslationError('PROVIDER_UNAVAILABLE', `The provider reported an error during streaming (${errorType}).`, { retryable: true, reason: 'stream-error' })
                }
                throw new TranslationError('STREAM_INTERRUPTED', `The provider reported an error during streaming (${errorType}).`, { reason: 'stream-error' })
            }
            default:
                // ping, content_block_stop, thinking/signature deltas and future event types.
                break
        }
        if (stopped) {
            break
        }
    }

    const outcome = stopReason === undefined ? 'completed' : stopOutcome(stopReason)
    if (outcome === 'blocked') {
        throw new TranslationError('CONTENT_BLOCKED', CONTENT_BLOCKED_MESSAGE)
    }
    if (!stopped) {
        throw new TranslationError('STREAM_INTERRUPTED', 'The provider closed the stream before finishing.', { reason: 'stream-closed' })
    }
    if (outcome === 'interrupted') {
        throw stoppedEarlyError(stopReason)
    }
    const hasUsage = usage.inputTokens !== undefined || usage.outputTokens !== undefined
    yield { type: 'completed', ...(hasUsage ? { usage } : {}), ...(outcome === 'truncated' ? { truncated: true } : {}) }
}

function readUsage(raw: { input_tokens?: unknown; output_tokens?: unknown } | undefined, into: TokenUsage): void {
    if (!raw) return
    if (typeof raw.input_tokens === 'number') into.inputTokens = raw.input_tokens
    if (typeof raw.output_tokens === 'number') into.outputTokens = raw.output_tokens
}
