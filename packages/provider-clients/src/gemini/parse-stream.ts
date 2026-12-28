import { type ChatEvent, type TokenUsage, TranslationError } from '@limid/core'
import { CONTENT_BLOCKED_MESSAGE, INVALID_REQUEST_ERROR_TYPE, looksLikeHtml, mapHttpError, type ProviderErrorHint } from '../shared/http-errors'
import { parseSseStream } from '../shared/parse-sse'
import { stoppedEarlyError } from '../shared/stop-reason'
import type { GeminiDialect } from './dialects'

interface GeminiFrame {
    candidates?: { content?: { parts?: { text?: unknown; thought?: unknown }[] }; finishReason?: unknown }[]
    promptFeedback?: { blockReason?: unknown }
    usageMetadata?: { promptTokenCount?: unknown; candidatesTokenCount?: unknown; thoughtsTokenCount?: unknown }
    error?: unknown
}

/** finishReason values that mean the provider refused the content. */
const BLOCKED_FINISH_REASONS = new Set(['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII', 'LANGUAGE', 'ESCALATION', 'IMAGE_SAFETY', 'IMAGE_PROHIBITED_CONTENT', 'IMAGE_RECITATION', 'IMAGE_OTHER'])
/** finishReason values that end the answer normally. */
const COMPLETED_FINISH_REASONS = new Set(['STOP', 'MAX_TOKENS'])

/**
 * Turn a Gemini `streamGenerateContent?alt=sse` body into ChatEvents.
 *
 * - each `data:` frame is a full GenerateContentResponse; text parts flagged
 *   `thought: true` are dropped;
 * - `promptFeedback.blockReason` or a blocking `finishReason` -> CONTENT_BLOCKED;
 * - `STOP` / `MAX_TOKENS` complete; any other finish reason is an interruption;
 * - there is no `[DONE]` sentinel: a stream that ends before a finish reason
 *   is STREAM_INTERRUPTED;
 * - usage: prompt tokens as input, candidates + thoughts as output.
 * - only the custom dialect treats an exact top-level `error: null` as absent.
 */
export async function* parseGeminiStream(body: ReadableStream<Uint8Array>, dialect: GeminiDialect['id']): AsyncGenerator<ChatEvent, void, undefined> {
    let finishReason: string | undefined
    let usage: TokenUsage | undefined

    for await (const event of parseSseStream(body)) {
        const data = event.data.trim()
        if (data.length === 0) {
            continue
        }
        let frame: GeminiFrame
        try {
            frame = JSON.parse(data) as GeminiFrame
        } catch {
            throw new TranslationError('STREAM_INTERRUPTED', 'The provider sent a malformed stream frame.', { reason: 'stream-parse' })
        }
        if (frame.error !== undefined && !(dialect === 'custom' && frame.error === null)) {
            const hint = readGeminiErrorHint(JSON.stringify(frame))
            const status = readGeminiStatusCode(frame.error) ?? 500
            throw mapGeminiHttpError(status, '', new Headers(), hint)
        }
        if (typeof frame.promptFeedback?.blockReason === 'string') {
            throw new TranslationError('CONTENT_BLOCKED', CONTENT_BLOCKED_MESSAGE)
        }
        if (frame.usageMetadata) {
            usage = readUsage(frame.usageMetadata) ?? usage
        }
        const candidate = frame.candidates?.[0]
        if (candidate) {
            for (const part of candidate.content?.parts ?? []) {
                if (part.thought === true) continue
                if (typeof part.text === 'string' && part.text.length > 0) {
                    yield { type: 'delta', text: part.text }
                }
            }
            if (typeof candidate.finishReason === 'string' && candidate.finishReason.length > 0) {
                finishReason = candidate.finishReason
                if (BLOCKED_FINISH_REASONS.has(finishReason)) {
                    throw new TranslationError('CONTENT_BLOCKED', CONTENT_BLOCKED_MESSAGE)
                }
                if (!COMPLETED_FINISH_REASONS.has(finishReason)) {
                    throw stoppedEarlyError(finishReason)
                }
            }
        }
    }

    if (finishReason === undefined) {
        throw new TranslationError('STREAM_INTERRUPTED', 'The provider closed the stream before finishing.', { reason: 'stream-closed' })
    }
    yield { type: 'completed', ...(usage ? { usage } : {}), ...(finishReason === 'MAX_TOKENS' ? { truncated: true } : {}) }
}

function readUsage(raw: { promptTokenCount?: unknown; candidatesTokenCount?: unknown; thoughtsTokenCount?: unknown }): TokenUsage | undefined {
    const usage: TokenUsage = {}
    if (typeof raw.promptTokenCount === 'number') {
        usage.inputTokens = raw.promptTokenCount
    }
    const candidates = typeof raw.candidatesTokenCount === 'number' ? raw.candidatesTokenCount : undefined
    const thoughts = typeof raw.thoughtsTokenCount === 'number' ? raw.thoughtsTokenCount : undefined
    if (candidates !== undefined || thoughts !== undefined) {
        usage.outputTokens = (candidates ?? 0) + (thoughts ?? 0)
    }
    return usage.inputTokens === undefined && usage.outputTokens === undefined ? undefined : usage
}

interface GeminiErrorBody {
    error?: { code?: unknown; status?: unknown; message?: unknown; details?: { reason?: unknown; '@type'?: unknown }[] }
}

/**
 * Gemini error bodies are `{ error: { code, status, details[] } }`, sometimes
 * wrapped in a single-element array. Only `status` and the first `reason`
 * are kept; the free-form message is never forwarded.
 */
export function readGeminiErrorHint(bodyText: string, headers?: Headers): ProviderErrorHint {
    if (looksLikeHtml(headers, bodyText)) return { shape: 'html' }
    try {
        const parsed = JSON.parse(bodyText) as GeminiErrorBody | GeminiErrorBody[]
        const body = Array.isArray(parsed) ? parsed[0] : parsed
        const error = body?.error
        if (!error || typeof error !== 'object') return {}
        // Anthropic / OpenAI error bodies carry `error.type`; Google never uses this field.
        if ((error as { type?: unknown }).type === INVALID_REQUEST_ERROR_TYPE) return { shape: 'google', type: INVALID_REQUEST_ERROR_TYPE }
        const reason = (error.details ?? []).map((detail) => detail.reason).find((value): value is string => typeof value === 'string')
        return {
            ...(reason !== undefined ? { code: reason } : {}),
            ...(typeof error.status === 'string' ? { type: error.status } : {}),
        }
    } catch {
        return {}
    }
}

function readGeminiStatusCode(error: unknown): number | undefined {
    return typeof error === 'object' && error !== null && typeof (error as { code?: unknown }).code === 'number' ? (error as { code: number }).code : undefined
}

/** Gemini reports a bad key as 400 API_KEY_INVALID rather than 401. */
export function mapGeminiHttpError(status: number, bodyText: string, headers: Headers, hint: ProviderErrorHint = readGeminiErrorHint(bodyText, headers)): TranslationError {
    if ((status === 400 || status === 403) && hint.code === 'API_KEY_INVALID') {
        return new TranslationError('AUTH_INVALID', 'The provider rejected the API key.', { status })
    }
    return mapHttpError(status, bodyText, headers, hint)
}
