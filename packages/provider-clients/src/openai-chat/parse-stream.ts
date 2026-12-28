import { type ChatEvent, type TokenUsage, TranslationError } from '@limid/core'
import { CONTENT_BLOCKED_MESSAGE } from '../shared/http-errors'
import { parseSseStream } from '../shared/parse-sse'
import { stopOutcome, stoppedEarlyError } from '../shared/stop-reason'

interface ChatCompletionChunk {
    choices?: {
        delta?: { content?: unknown; reasoning_content?: unknown }
        finish_reason?: unknown
    }[]
    usage?: { prompt_tokens?: unknown; completion_tokens?: unknown } | null
    error?: { message?: unknown; type?: unknown; code?: unknown }
}

/**
 * Turn an OpenAI Chat Completions SSE body into ChatEvents.
 *
 * Strict termination policy: a stream that ends without `[DONE]` or a
 * `finish_reason` is reported as STREAM_INTERRUPTED even if some text was
 * received. Raw frames are never exposed upstream.
 *
 * The last `finish_reason` decides how the answer ended, since some gateways
 * send one and then keep writing. Only a blocked answer ends at once.
 */
export async function* parseOpenAIChatStream(body: ReadableStream<Uint8Array>): AsyncGenerator<ChatEvent, void, undefined> {
    let finishReason: string | undefined
    let sawDone = false
    let usage: TokenUsage | undefined

    for await (const event of parseSseStream(body)) {
        const data = event.data.trim()
        if (data === '[DONE]') {
            sawDone = true
            break
        }
        if (data.length === 0) {
            continue
        }

        let chunk: ChatCompletionChunk
        try {
            chunk = JSON.parse(data) as ChatCompletionChunk
        } catch {
            throw new TranslationError('STREAM_INTERRUPTED', 'The provider sent a malformed stream frame.', { reason: 'stream-parse' })
        }

        if (chunk.error) {
            const hint = typeof chunk.error.code === 'string' ? chunk.error.code : typeof chunk.error.type === 'string' ? chunk.error.type : undefined
            throw new TranslationError(
                'PROVIDER_UNAVAILABLE',
                hint ? `The provider reported an error during streaming (${hint}).` : 'The provider reported an error during streaming.',
                { retryable: true, reason: 'stream-error' }
            )
        }

        if (chunk.usage) {
            usage = readUsage(chunk.usage)
        }

        const choice = chunk.choices?.[0]
        if (choice) {
            const content = choice.delta?.content
            if (typeof content === 'string' && content.length > 0) {
                yield { type: 'delta', text: content }
            }
            if (typeof choice.finish_reason === 'string' && choice.finish_reason.length > 0) {
                finishReason = choice.finish_reason
                if (stopOutcome(finishReason) === 'blocked') {
                    throw new TranslationError('CONTENT_BLOCKED', CONTENT_BLOCKED_MESSAGE)
                }
            }
        }
    }

    const outcome = finishReason === undefined ? undefined : stopOutcome(finishReason)
    if (outcome === 'interrupted') {
        throw stoppedEarlyError(finishReason)
    }
    if (outcome === undefined && !sawDone) {
        throw new TranslationError('STREAM_INTERRUPTED', 'The provider closed the stream before finishing.', { reason: 'stream-closed' })
    }
    yield { type: 'completed', ...(usage ? { usage } : {}), ...(outcome === 'truncated' ? { truncated: true } : {}) }
}

function readUsage(raw: { prompt_tokens?: unknown; completion_tokens?: unknown }): TokenUsage | undefined {
    const usage: TokenUsage = {}
    if (typeof raw.prompt_tokens === 'number') {
        usage.inputTokens = raw.prompt_tokens
    }
    if (typeof raw.completion_tokens === 'number') {
        usage.outputTokens = raw.completion_tokens
    }
    return usage.inputTokens === undefined && usage.outputTokens === undefined ? undefined : usage
}
