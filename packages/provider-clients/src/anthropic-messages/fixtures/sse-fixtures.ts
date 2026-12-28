/**
 * Hand-written SSE fixtures for the Anthropic Messages stream. Chunk
 * boundaries are part of the test, exactly like the OpenAI fixtures.
 */

const encoder = new TextEncoder()

export function chunk(text: string): Uint8Array {
    return encoder.encode(text)
}

function sse(event: string, data: Record<string, unknown>): string {
    return `event: ${event}\ndata: ${JSON.stringify({ type: event, ...data })}\n\n`
}

const messageStart = (inputTokens = 12): string =>
    sse('message_start', { message: { id: 'msg_1', type: 'message', role: 'assistant', content: [], model: 'claude-opus-5', stop_reason: null, usage: { input_tokens: inputTokens, output_tokens: 1 } } })
const textBlockStart = (index = 0): string => sse('content_block_start', { index, content_block: { type: 'text', text: '' } })
const textDelta = (text: string, index = 0): string => sse('content_block_delta', { index, delta: { type: 'text_delta', text } })
const blockStop = (index = 0): string => sse('content_block_stop', { index })
const messageDelta = (stopReason: string, outputTokens = 3): string => sse('message_delta', { delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: outputTokens } })
const messageStop = (): string => sse('message_stop', {})
const ping = (): string => sse('ping', {})

/** Plain English deltas with a ping in the middle; ends in end_turn + message_stop. */
export const englishDeltas: Uint8Array[] = [
    chunk(messageStart()),
    chunk(textBlockStart()),
    chunk(ping()),
    chunk(textDelta('Hello')),
    chunk(textDelta(', ')),
    chunk(textDelta('world')),
    chunk(blockStop()),
    chunk(messageDelta('end_turn')),
    chunk(messageStop()),
]

/** Several events in one chunk (Chinese). */
export const chineseMultiEventChunk: Uint8Array[] = [
    chunk(messageStart() + textBlockStart() + textDelta('你好') + textDelta('，') + textDelta('世界')),
    chunk(blockStop() + messageDelta('end_turn') + messageStop()),
]

/** A UTF-8 multi-byte character (界) split across two chunks. */
export function utf8SplitAcrossChunks(): Uint8Array[] {
    const full = chunk(textDelta('世界'))
    const text = new TextDecoder().decode(full)
    const prefixBytes = encoder.encode(text.slice(0, text.indexOf('界'))).length
    const splitAt = prefixBytes + 1
    return [chunk(messageStart() + textBlockStart()), full.slice(0, splitAt), full.slice(splitAt), chunk(blockStop() + messageDelta('end_turn') + messageStop())]
}

/** One SSE event split across two chunks. */
export const eventSplitAcrossChunks: Uint8Array[] = (() => {
    const line = textDelta('split line')
    const mid = Math.floor(line.length / 2)
    return [chunk(messageStart() + textBlockStart()), chunk(line.slice(0, mid)), chunk(line.slice(mid)), chunk(messageDelta('end_turn') + messageStop())]
})()

/** Thinking and signature deltas interleaved before the text block; none of it may leak. */
export const thinkingIgnored: Uint8Array[] = [
    chunk(messageStart()),
    chunk(sse('content_block_start', { index: 0, content_block: { type: 'thinking', thinking: '' } })),
    chunk(sse('content_block_delta', { index: 0, delta: { type: 'thinking_delta', thinking: 'private reasoning' } })),
    chunk(sse('content_block_delta', { index: 0, delta: { type: 'signature_delta', signature: 'abc' } })),
    chunk(blockStop(0)),
    chunk(textBlockStart(1)),
    chunk(textDelta('answer', 1)),
    chunk(blockStop(1)),
    chunk(messageDelta('end_turn')),
    chunk(messageStop()),
]

/** Stream that ends without message_stop. */
export const abruptEnd: Uint8Array[] = [chunk(messageStart() + textBlockStart()), chunk(textDelta('partial ')), chunk(textDelta('answer'))]

/** Provider emits an overloaded error mid-stream. */
export const midStreamOverloaded: Uint8Array[] = [
    chunk(messageStart() + textBlockStart() + textDelta('before')),
    chunk(sse('error', { error: { type: 'overloaded_error', message: 'Overloaded (internal id sk-secret)' } })),
]

/** Safety refusal: the model stops with stop_reason refusal. */
export const refusal: Uint8Array[] = [
    chunk(messageStart()),
    chunk(textBlockStart()),
    chunk(textDelta('I can')),
    chunk(messageDelta('refusal', 2)),
    chunk(messageStop()),
]

/** Output limit reached: stop_reason max_tokens still completes. */
export const maxTokens: Uint8Array[] = [
    chunk(messageStart() + textBlockStart() + textDelta('truncated')),
    chunk(messageDelta('max_tokens', 9) + messageStop()),
]

/** One text delta, then the given stop reason; undefined leaves out `message_delta`, as some gateways do. */
export const stoppedWith = (reason: string | undefined): Uint8Array[] => [
    chunk(messageStart() + textBlockStart() + textDelta('partial')),
    chunk((reason === undefined ? '' : messageDelta(reason, 9)) + messageStop()),
]

export const malformedJson: Uint8Array[] = [chunk('event: message_start\ndata: {"type": "message_start", "message": \n\n')]

export const unauthorizedBody = JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key sk-abc' }, request_id: 'req_1' })
export const rateLimitedBody = JSON.stringify({ type: 'error', error: { type: 'rate_limit_error', message: 'rate limited' } })
export const overloadedBody = JSON.stringify({ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } })
export const invalidRequestBody = JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'thinking.type.disabled is not supported' } })
