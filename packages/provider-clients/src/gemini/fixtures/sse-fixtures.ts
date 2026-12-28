/**
 * Hand-written SSE fixtures for `streamGenerateContent?alt=sse`. Every
 * `data:` frame is a full GenerateContentResponse.
 */

const encoder = new TextEncoder()

export function chunk(text: string): Uint8Array {
    return encoder.encode(text)
}

interface Part {
    text: string
    thought?: boolean
}

export function frame(parts: Part[], finishReason?: string, extra: Record<string, unknown> = {}): string {
    return `data: ${JSON.stringify({
        candidates: [{ content: { parts, role: 'model' }, index: 0, ...(finishReason ? { finishReason } : {}) }],
        modelVersion: 'gemini-3.8-flash',
        responseId: 'r1',
        ...extra,
    })}\n\n`
}

const usage = { usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 3, thoughtsTokenCount: 5, totalTokenCount: 20 } }

/** Custom proxies can put an explicit null error beside valid data in every frame. */
export const nullErrorDeltas: Uint8Array[] = [
    chunk(frame([{ text: 'private reasoning', thought: true }, { text: '你好' }], undefined, { error: null })),
    chunk(frame([{ text: '，世界' }], undefined, { error: null })),
    chunk(frame([], 'STOP', { ...usage, error: null })),
]

/** Same complete response, split inside a UTF-8 character and a JSON frame. */
export function nullErrorSplitAcrossChunks(): Uint8Array[] {
    const text = nullErrorDeltas.map(bytes => new TextDecoder().decode(bytes)).join('')
    const bytes = chunk(text)
    const utf8Split = chunk(text.slice(0, text.indexOf('界'))).length + 1
    return [bytes.slice(0, 17), bytes.slice(17, utf8Split), bytes.slice(utf8Split)]
}

/** Plain English deltas; the final frame carries STOP and usage. */
export const englishDeltas: Uint8Array[] = [
    chunk(frame([{ text: 'Hello' }])),
    chunk(frame([{ text: ', ' }])),
    chunk(frame([{ text: 'world' }], 'STOP', usage)),
]

/** Several frames in one chunk (Chinese). */
export const chineseMultiFrameChunk: Uint8Array[] = [
    chunk(frame([{ text: '你好' }]) + frame([{ text: '，' }]) + frame([{ text: '世界' }], 'STOP', usage)),
]

/** A UTF-8 multi-byte character (界) split across two chunks. */
export function utf8SplitAcrossChunks(): Uint8Array[] {
    const full = chunk(frame([{ text: '世界' }]))
    const text = new TextDecoder().decode(full)
    const prefixBytes = encoder.encode(text.slice(0, text.indexOf('界'))).length
    const splitAt = prefixBytes + 1
    return [full.slice(0, splitAt), full.slice(splitAt), chunk(frame([], 'STOP'))]
}

/** One frame split across two chunks. */
export const frameSplitAcrossChunks: Uint8Array[] = (() => {
    const line = frame([{ text: 'split line' }])
    const mid = Math.floor(line.length / 2)
    return [chunk(line.slice(0, mid)), chunk(line.slice(mid)), chunk(frame([], 'STOP'))]
})()

/** Thought summary parts must never reach the translation. */
export const thoughtsIgnored: Uint8Array[] = [
    chunk(frame([{ text: 'private reasoning', thought: true }])),
    chunk(frame([{ text: 'answer' }], 'STOP', usage)),
]

/** The prompt itself was blocked: no candidates at all. */
export const promptBlocked: Uint8Array[] = [
    chunk(`data: ${JSON.stringify({ promptFeedback: { blockReason: 'PROHIBITED_CONTENT', safetyRatings: [] }, usageMetadata: { promptTokenCount: 12, totalTokenCount: 12 } })}\n\n`),
]

/** The answer was cut off by the safety filter after some text. */
export const safetyFinish: Uint8Array[] = [
    chunk(frame([{ text: 'partial' }])),
    chunk(frame([], 'SAFETY')),
]

/** Output limit reached: MAX_TOKENS still completes. */
export const maxTokens: Uint8Array[] = [chunk(frame([{ text: 'truncated' }], 'MAX_TOKENS', usage))]

/** No finish reason before EOF. */
export const abruptEnd: Uint8Array[] = [chunk(frame([{ text: 'partial ' }])), chunk(frame([{ text: 'answer' }]))]

/** Unexpected finish reason. */
export const otherFinish: Uint8Array[] = [chunk(frame([{ text: 'x' }], 'MALFORMED_RESPONSE'))]

/** Error object inside a frame. */
export const midStreamError: Uint8Array[] = [
    chunk(frame([{ text: 'before' }])),
    chunk(`data: ${JSON.stringify({ error: { code: 503, message: 'The model is overloaded. sk-secret', status: 'UNAVAILABLE' } })}\n\n`),
]

export const malformedJson: Uint8Array[] = [chunk('data: {"candidates": [\n\n')]

export const invalidKeyBody = JSON.stringify({
    error: {
        code: 400,
        message: 'API key not valid. Please pass a valid API key.',
        status: 'INVALID_ARGUMENT',
        details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'API_KEY_INVALID', domain: 'googleapis.com' }],
    },
})
export const invalidKeyArrayBody = `[${invalidKeyBody}]`
export const permissionDeniedBody = JSON.stringify({ error: { code: 403, message: 'denied', status: 'PERMISSION_DENIED' } })
export const notFoundBody = JSON.stringify({ error: { code: 404, message: 'models/x is not found', status: 'NOT_FOUND' } })
export const rateLimitedBody = JSON.stringify({
    error: {
        code: 429,
        message: 'quota exceeded',
        status: 'RESOURCE_EXHAUSTED',
        details: [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '7s' }],
    },
})
export const unavailableBody = JSON.stringify({ error: { code: 503, message: 'overloaded', status: 'UNAVAILABLE' } })
export const invalidLevelBody = JSON.stringify({ error: { code: 400, message: 'Thinking level MINIMAL is not supported for this model.', status: 'INVALID_ARGUMENT' } })
