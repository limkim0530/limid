/**
 * Hand-written SSE fixtures for the OpenAI Chat Completions stream.
 * Each fixture is a list of byte chunks exactly as a fetch body would deliver
 * them, so chunk boundaries are part of the test.
 */

const encoder = new TextEncoder()

export function chunk(text: string): Uint8Array {
    return encoder.encode(text)
}

function frame(delta: Record<string, unknown>, finishReason: string | null = null, extra: Record<string, unknown> = {}): string {
    return `data: ${JSON.stringify({
        id: 'chatcmpl-1',
        object: 'chat.completion.chunk',
        choices: [{ index: 0, delta, finish_reason: finishReason }],
        ...extra,
    })}\n\n`
}

/** Plain English deltas, one event per chunk, ends with finish_reason + [DONE]. */
export const englishDeltas: Uint8Array[] = [
    chunk(frame({ role: 'assistant', content: '' })),
    chunk(frame({ content: 'Hello' })),
    chunk(frame({ content: ', ' })),
    chunk(frame({ content: 'world' })),
    chunk(frame({}, 'stop')),
    chunk(frame({}, null, { choices: [], usage: { prompt_tokens: 12, completion_tokens: 3 } }).replace('"choices":[{"index":0,"delta":{},"finish_reason":null}],', '')),
    chunk('data: [DONE]\n\n'),
]

/** Chinese deltas, several events in one chunk. */
export const chineseMultiEventChunk: Uint8Array[] = [
    chunk(frame({ content: '你好' }) + frame({ content: '，' }) + frame({ content: '世界' })),
    chunk(frame({}, 'stop') + 'data: [DONE]\n\n'),
]

/** A UTF-8 multi-byte character (界 = e7 95 8c) split across two chunks. */
export function utf8SplitAcrossChunks(): Uint8Array[] {
    const full = chunk(frame({ content: '世界' }))
    // find the byte offset of 界 (3 bytes) inside the frame and split in the middle of it
    const text = new TextDecoder().decode(full)
    const jieIndex = text.indexOf('界')
    const prefixBytes = encoder.encode(text.slice(0, jieIndex)).length
    const splitAt = prefixBytes + 1
    return [full.slice(0, splitAt), full.slice(splitAt), chunk(frame({}, 'stop')), chunk('data: [DONE]\n\n')]
}

/** One SSE line split across two chunks. */
export const lineSplitAcrossChunks: Uint8Array[] = (() => {
    const line = frame({ content: 'split line' })
    const mid = Math.floor(line.length / 2)
    return [chunk(line.slice(0, mid)), chunk(line.slice(mid)), chunk(frame({}, 'stop')), chunk('data: [DONE]\n\n')]
})()

/** Comments, blank keep-alives and CRLF line endings. */
export const commentsAndCrlf: Uint8Array[] = [
    chunk(': keep-alive\r\n\r\n'),
    chunk(frame({ content: 'crlf' }).replace(/\n/g, '\r\n')),
    chunk('\r\n: another comment\r\n'),
    chunk(frame({}, 'stop').replace(/\n/g, '\r\n')),
    chunk('data: [DONE]\r\n\r\n'),
]

/** Stream that finishes with [DONE] but never sends a finish_reason. */
export const doneWithoutFinishReason: Uint8Array[] = [chunk(frame({ content: 'ok' })), chunk('data: [DONE]\n\n')]

/** Stream that ends abruptly: deltas, then EOF. */
export const abruptEnd: Uint8Array[] = [chunk(frame({ content: 'partial ' })), chunk(frame({ content: 'answer' }))]

/** Provider emits an error frame mid-stream. */
export const midStreamErrorFrame: Uint8Array[] = [
    chunk(frame({ content: 'before' })),
    chunk(`data: ${JSON.stringify({ error: { message: 'internal detail with sk-secret', type: 'server_error', code: 'overloaded' } })}\n\n`),
]

/** Reasoning models stream reasoning_content that must not leak into the translation. */
export const reasoningContentIgnored: Uint8Array[] = [
    chunk(frame({ reasoning_content: 'thinking about it' })),
    chunk(frame({ content: 'answer' })),
    chunk(frame({}, 'stop')),
    chunk('data: [DONE]\n\n'),
]

export const malformedJson: Uint8Array[] = [chunk('data: {"choices": [\n\n')]

/** Content filtering (Azure / OpenAI) ends the stream with finish_reason content_filter. */
export const contentFilterFinish: Uint8Array[] = [
    chunk(frame({ content: 'partial' })),
    chunk(frame({}, 'content_filter')),
    chunk('data: [DONE]\n\n'),
]

/** One text delta, then the given finish reason. */
export const finishedWith = (reason: string): Uint8Array[] => [chunk(frame({ content: 'partial' })), chunk(frame({}, reason)), chunk('data: [DONE]\n\n')]

/** A reason on a chunk that is not the last one, as xAI and some gateways send it. */
export const reasonBeforeMoreText = (early: string, last: string | null): Uint8Array[] => [
    chunk(frame({ content: 'first ' }, early)),
    chunk(frame({ content: 'second' })),
    ...(last === null ? [] : [chunk(frame({}, last))]),
    chunk('data: [DONE]\n\n'),
]

export const unauthorizedBody = JSON.stringify({
    error: { message: 'Incorrect API key provided: sk-abc***', type: 'invalid_request_error', code: 'invalid_api_key' },
})

export const rateLimitedBody = JSON.stringify({
    error: { message: 'Rate limit reached', type: 'requests', code: 'rate_limit_exceeded' },
})

export const unsupportedParameterBody = JSON.stringify({
    error: { message: "Unsupported parameter: 'temperature'", type: 'invalid_request_error', code: 'unsupported_parameter', param: 'temperature' },
})
