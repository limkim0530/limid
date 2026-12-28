/**
 * Hand-written SSE fixtures for the OpenAI Responses stream. Chunk boundaries are part of the test, exactly
 * like the Chat Completions and Anthropic fixtures. Every frame carries the event name twice (`event:` line
 * and `data.type`) as the API does, plus a `sequence_number` the parser must ignore.
 */

const encoder = new TextEncoder()

export function chunk(text: string): Uint8Array {
    return encoder.encode(text)
}

let sequence = 0

function sse(type: string, data: Record<string, unknown>): string {
    sequence += 1
    return `event: ${type}\ndata: ${JSON.stringify({ type, sequence_number: sequence, ...data })}\n\n`
}

const responseObject = (status: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
    id: 'resp_1', object: 'response', created_at: 1_726_700_000, status, model: 'gpt-5.4', output: [], store: false, ...extra,
})

const created = (): string => sse('response.created', { response: responseObject('in_progress') })
const inProgress = (): string => sse('response.in_progress', { response: responseObject('in_progress') })
const itemAdded = (): string => sse('response.output_item.added', { output_index: 0, item: { id: 'msg_1', type: 'message', status: 'in_progress', role: 'assistant', content: [] } })
const partAdded = (): string => sse('response.content_part.added', { item_id: 'msg_1', output_index: 0, content_index: 0, part: { type: 'output_text', text: '', annotations: [] } })
const textDelta = (delta: string): string => sse('response.output_text.delta', { item_id: 'msg_1', output_index: 0, content_index: 0, delta, logprobs: [], obfuscation: 'Xy12' })
const textDone = (text: string): string => sse('response.output_text.done', { item_id: 'msg_1', output_index: 0, content_index: 0, text, logprobs: [] })
const partDone = (text: string): string => sse('response.content_part.done', { item_id: 'msg_1', output_index: 0, content_index: 0, part: { type: 'output_text', text, annotations: [] } })
const itemDone = (): string => sse('response.output_item.done', { output_index: 0, item: { id: 'msg_1', type: 'message', status: 'completed', role: 'assistant', content: [] } })
const completed = (inputTokens = 12, outputTokens = 3): string => sse('response.completed', { response: responseObject('completed', { usage: { input_tokens: inputTokens, input_tokens_details: { cached_tokens: 0 }, output_tokens: outputTokens, output_tokens_details: { reasoning_tokens: 1 }, total_tokens: inputTokens + outputTokens } }) })
const incomplete = (reason: string | undefined, outputTokens = 9): string => sse('response.incomplete', { response: responseObject('incomplete', { incomplete_details: reason === undefined ? null : { reason }, usage: { input_tokens: 12, output_tokens: outputTokens } }) })
const failed = (code: string, message: string): string => sse('response.failed', { response: responseObject('failed', { error: { code, message } }) })

/** Plain English deltas with the full envelope; ends in response.completed with usage. */
export const englishDeltas: Uint8Array[] = [
    chunk(created()),
    chunk(inProgress()),
    chunk(itemAdded()),
    chunk(partAdded()),
    chunk(textDelta('Hello')),
    chunk(textDelta(', ')),
    chunk(textDelta('world')),
    chunk(textDone('Hello, world')),
    chunk(partDone('Hello, world')),
    chunk(itemDone()),
    chunk(completed()),
]

/** Several events in one chunk (Chinese), no usage in the terminal frame. */
export const chineseMultiEventChunk: Uint8Array[] = [
    chunk(created() + itemAdded() + partAdded() + textDelta('你好') + textDelta('，') + textDelta('世界')),
    chunk(textDone('你好，世界') + sse('response.completed', { response: responseObject('completed') })),
]

/** A UTF-8 multi-byte character (界) split across two chunks. */
export function utf8SplitAcrossChunks(): Uint8Array[] {
    const full = chunk(textDelta('世界'))
    const text = new TextDecoder().decode(full)
    const prefixBytes = encoder.encode(text.slice(0, text.indexOf('界'))).length
    const splitAt = prefixBytes + 1
    return [chunk(created() + partAdded()), full.slice(0, splitAt), full.slice(splitAt), chunk(completed())]
}

/** One SSE event split across two chunks. */
export const eventSplitAcrossChunks: Uint8Array[] = (() => {
    const line = textDelta('split line')
    const mid = Math.floor(line.length / 2)
    return [chunk(created()), chunk(line.slice(0, mid)), chunk(line.slice(mid)), chunk(completed())]
})()

/** Reasoning summary events interleaved before the text; nothing of them may leak. */
export const reasoningIgnored: Uint8Array[] = [
    chunk(created()),
    chunk(sse('response.output_item.added', { output_index: 0, item: { id: 'rs_1', type: 'reasoning', summary: [] } })),
    chunk(sse('response.reasoning_summary_part.added', { item_id: 'rs_1', output_index: 0, summary_index: 0, part: { type: 'summary_text', text: '' } })),
    chunk(sse('response.reasoning_summary_text.delta', { item_id: 'rs_1', output_index: 0, summary_index: 0, delta: 'private reasoning' })),
    chunk(sse('response.reasoning_text.delta', { item_id: 'rs_1', output_index: 0, content_index: 0, delta: 'more private reasoning' })),
    chunk(sse('response.output_item.done', { output_index: 0, item: { id: 'rs_1', type: 'reasoning', summary: [{ type: 'summary_text', text: 'private reasoning' }] } })),
    chunk(itemAdded() + partAdded()),
    chunk(textDelta('answer')),
    chunk(sse('response.output_text.annotation.added', { item_id: 'msg_1', output_index: 0, content_index: 0, annotation_index: 0, annotation: { type: 'url_citation', url: 'https://example.com', title: 'x' } })),
    chunk(completed()),
]

/** Frames without a `type` field: the parser falls back to the `event:` name. */
export const typeFromEventName: Uint8Array[] = [
    chunk('event: response.output_text.delta\ndata: {"delta":"named"}\n\n'),
    chunk('event: response.completed\ndata: {"response":{"usage":{"input_tokens":1,"output_tokens":1}}}\n\n'),
]

/** Stream that ends without a terminal event. */
export const abruptEnd: Uint8Array[] = [chunk(created() + partAdded()), chunk(textDelta('partial ')), chunk(textDelta('answer'))]

/** A compatible proxy appends `data: [DONE]` after the terminal event; a `[DONE]` without one is still an interruption. */
export const doneAfterCompleted: Uint8Array[] = [chunk(textDelta('ok')), chunk(completed()), chunk('data: [DONE]\n\n')]
export const doneWithoutTerminal: Uint8Array[] = [chunk(textDelta('ok')), chunk('data: [DONE]\n\n')]

/** Frames after the terminal event are never read. */
export const framesAfterCompleted: Uint8Array[] = [chunk(textDelta('first')), chunk(completed()), chunk(textDelta('late')), chunk(failed('server_error', 'too late'))]

/** Output limit reached: response.incomplete with max_output_tokens still completes, flagged as truncated. */
export const incompleteMaxOutputTokens: Uint8Array[] = [chunk(created() + textDelta('truncated')), chunk(incomplete('max_output_tokens'))]

/** Content filter: response.incomplete with content_filter after partial text. */
export const incompleteContentFilter: Uint8Array[] = [chunk(created() + textDelta('partial')), chunk(incomplete('content_filter'))]

/** Any other incomplete reason, or none at all, is an interruption. */
export const incompleteMaxMessages: Uint8Array[] = [chunk(textDelta('x')), chunk(incomplete('max_messages'))]
export const incompleteNoReason: Uint8Array[] = [chunk(textDelta('x')), chunk(incomplete(undefined))]

/** Safety refusal: the model answers with a refusal content part instead of text. */
export const refusal: Uint8Array[] = [
    chunk(created() + itemAdded()),
    chunk(textDelta('I can')),
    chunk(sse('response.content_part.added', { item_id: 'msg_1', output_index: 0, content_index: 1, part: { type: 'refusal', refusal: '' } })),
    chunk(sse('response.refusal.delta', { item_id: 'msg_1', output_index: 0, content_index: 1, delta: "I'm sorry, I can't help with that." })),
    chunk(sse('response.refusal.done', { item_id: 'msg_1', output_index: 0, content_index: 1, refusal: "I'm sorry, I can't help with that." })),
    chunk(completed()),
]

/** response.failed with the three code families the parser distinguishes. */
export const failedRateLimit: Uint8Array[] = [chunk(created()), chunk(failed('rate_limit_exceeded', 'Rate limit reached for org sk-secret'))]
export const failedInvalidPrompt: Uint8Array[] = [chunk(created()), chunk(failed('invalid_prompt', 'Invalid prompt: your prompt was flagged as potentially violating our usage policy.'))]
export const failedServerError: Uint8Array[] = [chunk(created() + textDelta('before')), chunk(failed('server_error', 'The server had an error (internal id sk-secret)'))]

/** Top-level `error` event (not wrapped in a response object). */
export const topLevelError: Uint8Array[] = [
    chunk(created()),
    chunk(sse('error', { code: 'server_error', message: 'Something went wrong with sk-secret', param: null })),
]
export const topLevelErrorRateLimit: Uint8Array[] = [chunk(sse('error', { code: 'rate_limit_exceeded', message: 'slow down', param: null }))]

export const malformedJson: Uint8Array[] = [chunk('event: response.created\ndata: {"type": "response.created", "response": \n\n')]

export const unauthorizedBody = JSON.stringify({
    error: { message: 'Incorrect API key provided: sk-abc***', type: 'invalid_request_error', param: null, code: 'invalid_api_key' },
})

export const rateLimitedBody = JSON.stringify({
    error: { message: 'Rate limit reached', type: 'rate_limit_error', param: null, code: 'rate_limit_exceeded' },
})

export const unsupportedParameterBody = JSON.stringify({
    error: { message: "Unsupported parameter: 'temperature' is not supported with this model.", type: 'invalid_request_error', param: 'temperature', code: 'unsupported_parameter' },
})

/** OpenAI's Chat Completions reply for a Responses-only model (Codex CLI / LibreChat issue records, 2025-06 / 2025-08). */
export const responsesOnlyModelBody = JSON.stringify({
    error: { message: 'This model is only supported in v1/responses and not in v1/chat/completions.', type: 'invalid_request_error', param: 'model', code: null },
})
