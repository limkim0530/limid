import type { ChatEvent } from '@limid/core'
import { describe, expect, it, vi } from 'vitest'
import { fakeFetch, sseResponse, streamFromChunks, type FakeFetch } from '../openai-chat/test-utils/fake-fetch'
import { normalizeBaseUrl } from '../shared/normalize-base-url'
import { createGeminiGateway } from './client'
import { GEMINI_CUSTOM_DIALECT, GEMINI_STANDARD_DIALECT, type GeminiDialect } from './dialects'
import * as fx from './fixtures/sse-fixtures'
import { mapGeminiHttpError, parseGeminiStream, readGeminiErrorHint } from './parse-stream'
import { profile } from '../test-utils/profile'

const request = { messages: [{ role: 'system' as const, content: 'sys' }, { role: 'user' as const, content: 'hi' }] }

async function collect(iterable: AsyncIterable<ChatEvent>): Promise<ChatEvent[]> {
    const out: ChatEvent[] = []
    for await (const event of iterable) out.push(event)
    return out
}

function parse(chunks: Uint8Array[]): Promise<ChatEvent[]> {
    return collect(parseGeminiStream(streamFromChunks(chunks), 'standard'))
}

function textOf(events: ChatEvent[]): string {
    return events.map((e) => (e.type === 'delta' ? e.text : '')).join('')
}

async function observe(iterable: AsyncIterable<ChatEvent>): Promise<{ events: ChatEvent[]; error?: unknown }> {
    const events: ChatEvent[] = []
    try {
        for await (const event of iterable) events.push(event)
        return { events }
    } catch (error) {
        return { events, error }
    }
}

describe('parseGeminiStream fixtures', () => {
    it('english deltas; usage counts thoughts as output', async () => {
        const events = await parse(fx.englishDeltas)
        expect(textOf(events)).toBe('Hello, world')
        expect(events.at(-1)).toEqual({ type: 'completed', usage: { inputTokens: 12, outputTokens: 8 } })
    })

    it('several frames in one chunk (Chinese)', async () => {
        expect(textOf(await parse(fx.chineseMultiFrameChunk))).toBe('你好，世界')
    })

    it('UTF-8 character split across chunks', async () => {
        expect(textOf(await parse(fx.utf8SplitAcrossChunks()))).toBe('世界')
    })

    it('one frame split across chunks', async () => {
        expect(textOf(await parse(fx.frameSplitAcrossChunks))).toBe('split line')
    })

    it('ignores thought parts', async () => {
        const events = await parse(fx.thoughtsIgnored)
        expect(textOf(events)).toBe('answer')
        expect(JSON.stringify(events)).not.toContain('private reasoning')
    })

    it('blocked prompt is CONTENT_BLOCKED', async () => {
        await expect(parse(fx.promptBlocked)).rejects.toMatchObject({ code: 'CONTENT_BLOCKED', retryable: false })
    })

    it('SAFETY finish is CONTENT_BLOCKED after the partial text was delivered', async () => {
        const seen: ChatEvent[] = []
        await expect((async () => {
            for await (const event of parseGeminiStream(streamFromChunks(fx.safetyFinish), 'standard')) seen.push(event)
        })()).rejects.toMatchObject({ code: 'CONTENT_BLOCKED' })
        expect(textOf(seen)).toBe('partial')
    })

    it('MAX_TOKENS completes as truncated; missing finish reason and other reasons interrupt', async () => {
        const events = await parse(fx.maxTokens)
        expect(events.at(-1)).toMatchObject({ type: 'completed', truncated: true })
        expect((await parse(fx.englishDeltas)).at(-1)).not.toHaveProperty('truncated')
        await expect(parse(fx.abruptEnd)).rejects.toMatchObject({ code: 'STREAM_INTERRUPTED' })
        await expect(parse(fx.otherFinish)).rejects.toMatchObject({ code: 'STREAM_INTERRUPTED' })
    })

    it('mid-stream error object maps by its code and does not leak the message', async () => {
        try {
            await parse(fx.midStreamError)
            throw new Error('expected rejection')
        } catch (error) {
            expect(error).toMatchObject({ code: 'PROVIDER_UNAVAILABLE', retryable: true, status: 503 })
            expect((error as Error).message).not.toContain('sk-secret')
        }
    })

    it('malformed JSON is STREAM_INTERRUPTED', async () => {
        await expect(parse(fx.malformedJson)).rejects.toMatchObject({ code: 'STREAM_INTERRUPTED' })
    })
})

describe('gemini error mapping', () => {
    it('reads status and reason from object and array bodies', () => {
        expect(readGeminiErrorHint(fx.invalidKeyBody)).toEqual({ code: 'API_KEY_INVALID', type: 'INVALID_ARGUMENT' })
        expect(readGeminiErrorHint(fx.invalidKeyArrayBody)).toEqual({ code: 'API_KEY_INVALID', type: 'INVALID_ARGUMENT' })
        expect(readGeminiErrorHint(fx.unavailableBody)).toEqual({ type: 'UNAVAILABLE' })
        expect(readGeminiErrorHint('<html>')).toEqual({ shape: 'html' })
        expect(readGeminiErrorHint('not json')).toEqual({})
    })

    it('recognises Anthropic / OpenAI error bodies and web pages as endpoint mismatches', () => {
        const anthropicShaped = JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'messages: field required' } })
        expect(readGeminiErrorHint(anthropicShaped)).toEqual({ shape: 'google', type: 'invalid_request_error' })
        const mismatch = mapGeminiHttpError(400, anthropicShaped, new Headers())
        expect(mismatch).toMatchObject({ code: 'CONFIG_INVALID', reason: 'endpoint-protocol-mismatch', status: 400 })
        expect(mismatch.message).not.toContain('field required')
        expect(mapGeminiHttpError(200, '<!DOCTYPE html><html>', new Headers())).toMatchObject({ code: 'CONFIG_INVALID', reason: 'endpoint-not-api' })
        expect(mapGeminiHttpError(502, '', new Headers({ 'content-type': 'text/html; charset=utf-8' }))).toMatchObject({ reason: 'endpoint-not-api' })
    })

    it('400 API_KEY_INVALID -> AUTH_INVALID; other 400s -> CONFIG_INVALID with the status hint', () => {
        const auth = mapGeminiHttpError(400, fx.invalidKeyBody, new Headers())
        expect(auth).toMatchObject({ code: 'AUTH_INVALID', status: 400, retryable: false })
        expect(auth.message).not.toContain('API key not valid')
        expect(mapGeminiHttpError(400, fx.invalidKeyArrayBody, new Headers()).code).toBe('AUTH_INVALID')
        const invalid = mapGeminiHttpError(400, fx.invalidLevelBody, new Headers())
        expect(invalid.code).toBe('CONFIG_INVALID')
        expect(invalid.message).toContain('INVALID_ARGUMENT')
        expect(invalid.message).not.toContain('MINIMAL')
    })

    it('403 / 404 / 429 / 503', () => {
        expect(mapGeminiHttpError(403, fx.permissionDeniedBody, new Headers())).toMatchObject({ code: 'AUTH_INVALID', status: 403 })
        expect(mapGeminiHttpError(404, fx.notFoundBody, new Headers())).toMatchObject({ code: 'CONFIG_INVALID', status: 404 })
        expect(mapGeminiHttpError(429, fx.rateLimitedBody, new Headers({ 'retry-after': '7' }))).toMatchObject({ code: 'RATE_LIMITED', retryable: true })
        expect(mapGeminiHttpError(503, fx.unavailableBody, new Headers())).toMatchObject({ code: 'PROVIDER_UNAVAILABLE', retryable: true })
    })
})

function gateway(fake: FakeFetch, overrides: Partial<Parameters<typeof createGeminiGateway>[0]> = {}) {
    return createGeminiGateway({
        fetch: fake.fetch,
        dialect: GEMINI_STANDARD_DIALECT,
        baseUrl: normalizeBaseUrl('https://generativelanguage.googleapis.com').url,
        apiKey: 'AIza-test',
        model: 'gemini-3.8-flash',
        capabilities: profile('gemini-generate-content', 'gemini-3.8-flash'),
        preferences: { reasoning: { mode: 'provider-default' } },
        ...overrides,
    })
}

describe('createGeminiGateway', () => {
    it('posts to the model path with alt=sse and the key header only', async () => {
        const fake = fakeFetch(() => sseResponse(fx.englishDeltas))
        const events = await collect(gateway(fake).stream(request, new AbortController().signal))
        expect(textOf(events)).toBe('Hello, world')
        const sent = fake.requests[0]
        expect(sent?.url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:streamGenerateContent?alt=sse')
        expect(sent?.headers['x-goog-api-key']).toBe('AIza-test')
        expect(sent?.body).toEqual({ systemInstruction: { parts: [{ text: 'sys' }] }, contents: [{ role: 'user', parts: [{ text: 'hi' }] }] })
        expect(JSON.stringify(sent?.body)).not.toContain('AIza-test')
        expect(sent?.url).not.toContain('AIza-test')
    })

    it('maps a 400 API_KEY_INVALID response to AUTH_INVALID without parsing a stream', async () => {
        const fake = fakeFetch(() => new Response(fx.invalidKeyBody, { status: 400 }))
        await expect(collect(gateway(fake).stream(request, new AbortController().signal))).rejects.toMatchObject({ code: 'AUTH_INVALID', status: 400 })
    })

    it('rethrows AbortError when cancelled mid-stream', async () => {
        const controller = new AbortController()
        const fake = fakeFetch(() => sseResponse(fx.abruptEnd, {}, { delayMs: 5, signal: controller.signal }))
        const iterator = gateway(fake).stream(request, controller.signal)[Symbol.asyncIterator]()
        await iterator.next()
        controller.abort()
        await expect(iterator.next()).rejects.toMatchObject({ name: 'AbortError' })
        expect(fake.requests[0]?.signal).toBe(controller.signal)
    })

    it('sends the thinking level and reports warnings for dropped temperature', async () => {
        const fake = fakeFetch(() => sseResponse(fx.englishDeltas))
        const warnings: unknown[] = []
        await collect(gateway(fake, {
            preferences: { reasoning: { mode: 'effort', value: 'low' }, temperature: 0.2 },
            onWarnings: (w) => warnings.push(...w),
        }).stream(request, new AbortController().signal))
        expect(warnings).toEqual([expect.objectContaining({ field: 'temperature' })])
        expect(fake.requests[0]?.body).toMatchObject({ generationConfig: { thinkingConfig: { thinkingLevel: 'low' } } })
        expect(JSON.stringify(fake.requests[0]?.body)).not.toContain('temperature')
    })
})

describe('Gemini custom null-error streams', () => {
    const dialects = ['custom', 'standard'] as const

    it.each(dialects)('%s still accepts responses without an error field', async dialect => {
        const events = await collect(parseGeminiStream(streamFromChunks(fx.englishDeltas), dialect))
        expect(textOf(events)).toBe('Hello, world')
        expect(events.at(-1)).toEqual({ type: 'completed', usage: { inputTokens: 12, outputTokens: 8 } })
    })

    it.each([0, 1, 2])('isolates a null error in frame %i using identical bytes', async nullIndex => {
        const chunks = fx.englishDeltas.map((bytes, index) => {
            if (index !== nullIndex) return bytes
            const data = JSON.parse(new TextDecoder().decode(bytes).slice('data: '.length)) as Record<string, unknown>
            return fx.chunk(`data: ${JSON.stringify({ ...data, error: null })}\n\n`)
        })
        const custom = await observe(parseGeminiStream(streamFromChunks(chunks), 'custom'))
        expect(custom.error).toBeUndefined()
        expect(textOf(custom.events)).toBe('Hello, world')
        expect(custom.events.at(-1)).toEqual({ type: 'completed', usage: { inputTokens: 12, outputTokens: 8 } })
        const standard = await observe(parseGeminiStream(streamFromChunks(chunks), 'standard'))
        expect(standard.error).toMatchObject({ code: 'PROVIDER_UNAVAILABLE', status: 500 })
        expect(textOf(standard.events)).toBe(['', 'Hello', 'Hello, '][nullIndex])
        expect(standard.events.some(event => event.type === 'completed')).toBe(false)
    })

    it.each([
        { name: 'one chunk', chunks: [fx.chunk(fx.nullErrorDeltas.map(bytes => new TextDecoder().decode(bytes)).join(''))] },
        { name: 'separate frames', chunks: fx.nullErrorDeltas },
        { name: 'split UTF-8 and JSON', chunks: fx.nullErrorSplitAcrossChunks() },
    ])('keeps text, thought filtering and usage with null errors: $name', async ({ chunks }) => {
        const events = await collect(parseGeminiStream(streamFromChunks(chunks), 'custom'))
        expect(textOf(events)).toBe('你好，世界')
        expect(events.at(-1)).toEqual({ type: 'completed', usage: { inputTokens: 12, outputTokens: 8 } })
        expect(events.filter(event => event.type === 'completed')).toHaveLength(1)
        expect(JSON.stringify(events)).not.toContain('private reasoning')
    })

    it.each([
        { name: 'null only', data: { error: null } },
        { name: 'usage only', data: { error: null, usageMetadata: { promptTokenCount: 7, thoughtsTokenCount: 2 } } },
    ])('requires a real finish reason after $name', async ({ data }) => {
        const initial = fx.chunk(`data: ${JSON.stringify(data)}\n\n`)
        await expect(collect(parseGeminiStream(streamFromChunks([initial]), 'custom'))).rejects.toMatchObject({ code: 'STREAM_INTERRUPTED', reason: 'stream-closed' })
        const events = await collect(parseGeminiStream(streamFromChunks([initial, fx.chunk(fx.frame([], 'STOP', { error: null }))]), 'custom'))
        expect(events).toEqual([{ type: 'completed', ...('usageMetadata' in data ? { usage: { inputTokens: 7, outputTokens: 2 } } : {}) }])
    })

    it('does not complete a null stream with text but no finish reason', async () => {
        const result = await observe(parseGeminiStream(streamFromChunks(fx.nullErrorDeltas.slice(0, 2)), 'custom'))
        expect(textOf(result.events)).toBe('你好，世界')
        expect(result.error).toMatchObject({ code: 'STREAM_INTERRUPTED', reason: 'stream-closed' })
        expect(result.events.some(event => event.type === 'completed')).toBe(false)
    })

    it.each([
        { name: 'prompt block', chunks: [fx.chunk('data: {"error":null,"promptFeedback":{"blockReason":"PROHIBITED_CONTENT"}}\n\n')], text: '' },
        { name: 'SAFETY finish', chunks: [fx.chunk(fx.frame([{ text: 'partial' }], undefined, { error: null })), fx.chunk(fx.frame([], 'SAFETY', { error: null }))], text: 'partial' },
    ])('keeps $name blocked beside a null error', async ({ chunks, text }) => {
        const result = await observe(parseGeminiStream(streamFromChunks(chunks), 'custom'))
        expect(result.error).toMatchObject({ code: 'CONTENT_BLOCKED', retryable: false })
        expect(textOf(result.events)).toBe(text)
        expect(result.events.some(event => event.type === 'completed')).toBe(false)
    })

    it.each(dialects.flatMap(dialect => [false, 0, '', {}, [], 'private-error-marker'].map(error => ({ dialect, error }))))('$dialect rejects the non-null error $error before text or STOP', async ({ dialect, error }) => {
        const result = await observe(parseGeminiStream(streamFromChunks([fx.chunk(fx.frame([{ text: 'not delivered' }], 'STOP', { error }))]), dialect))
        expect(result.error).toMatchObject({ code: 'PROVIDER_UNAVAILABLE', status: 500 })
        expect(result.events).toEqual([])
        expect((result.error as Error).message).not.toContain('private-error-marker')
    })

    it.each(dialects.flatMap(dialect => [
        { status: 400, type: 'INVALID_ARGUMENT', code: 'AUTH_INVALID', details: [{ reason: 'API_KEY_INVALID' }] },
        { status: 429, type: 'RESOURCE_EXHAUSTED', code: 'RATE_LIMITED', details: [] },
        { status: 503, type: 'UNAVAILABLE', code: 'PROVIDER_UNAVAILABLE', details: [] },
    ].map(error => ({ dialect, ...error }))))('$dialect keeps the stable $status error and partial text', async ({ dialect, status, type, code, details }) => {
        const chunks = [fx.chunk(fx.frame([{ text: 'partial' }])), fx.chunk(fx.frame([{ text: 'not delivered' }], 'STOP', { error: { code: status, status: type, details, message: 'private-error-marker' } }))]
        const result = await observe(parseGeminiStream(streamFromChunks(chunks), dialect))
        expect(result.error).toMatchObject({ code, status })
        expect((result.error as Error).message).not.toContain('private-error-marker')
        expect(textOf(result.events)).toBe('partial')
        expect(result.events.some(event => event.type === 'completed')).toBe(false)
    })

    it('keeps a real error after STOP as failure rather than emitting completed early', async () => {
        const result = await observe(parseGeminiStream(streamFromChunks([
            fx.chunk(fx.frame([{ text: 'partial' }], 'STOP', { error: null })),
            fx.chunk('data: {"error":{"code":503,"status":"UNAVAILABLE","message":"private-error-marker"}}\n\n'),
        ]), 'custom'))
        expect(result.error).toMatchObject({ code: 'PROVIDER_UNAVAILABLE', status: 503 })
        expect(result.events).toEqual([{ type: 'delta', text: 'partial' }])
    })

    it('does not treat nested null metadata as a top-level error in the strict dialect', async () => {
        const chunks = [fx.chunk(fx.frame([{ text: 'answer' }], 'STOP', { metadata: { error: null } }))]
        expect(await collect(parseGeminiStream(streamFromChunks(chunks), 'standard'))).toEqual([{ type: 'delta', text: 'answer' }, { type: 'completed' }])
    })

    it('wires concurrent gateways independently for the same null response', async () => {
        const fake = fakeFetch(() => sseResponse(fx.nullErrorDeltas, {}, { delayMs: 2 }))
        const [custom, standard] = await Promise.all([
            observe(gateway(fake, { dialect: GEMINI_CUSTOM_DIALECT }).stream(request, new AbortController().signal)),
            observe(gateway(fake).stream(request, new AbortController().signal)),
        ])
        expect(textOf(custom.events)).toBe('你好，世界')
        expect(custom.events.at(-1)?.type).toBe('completed')
        expect(standard.error).toMatchObject({ code: 'PROVIDER_UNAVAILABLE', status: 500 })
        expect(standard.events).toEqual([])
        expect(fake.requests).toHaveLength(2)
    })

    it.each(dialects)('captures %s before fetch waits; changing options affects the next stream only', async initial => {
        let release!: () => void
        const wait = new Promise<void>(resolve => { release = resolve })
        const fake = fakeFetch(async () => { await wait; return sseResponse(fx.nullErrorDeltas) })
        const dialect: GeminiDialect = { ...GEMINI_STANDARD_DIALECT, id: initial }
        const client = gateway(fake, { dialect })
        const first = observe(client.stream(request, new AbortController().signal))
        await vi.waitFor(() => expect(fake.requests).toHaveLength(1))
        dialect.id = initial === 'custom' ? 'standard' : 'custom'
        release()
        const firstResult = await first
        const secondResult = await observe(client.stream(request, new AbortController().signal))
        const success = initial === 'custom' ? firstResult : secondResult
        const strict = initial === 'standard' ? firstResult : secondResult
        expect(textOf(success.events)).toBe('你好，世界')
        expect(success.events.at(-1)?.type).toBe('completed')
        expect(strict.error).toMatchObject({ code: 'PROVIDER_UNAVAILABLE', status: 500 })
        expect(strict.events).toEqual([])
        expect(fake.requests).toHaveLength(2)
    })

    it('completes null MAX_TOKENS and calls onTruncated exactly once', async () => {
        const fake = fakeFetch(() => sseResponse([fx.chunk(fx.frame([{ text: 'truncated' }], 'MAX_TOKENS', { error: null }))]))
        const onTruncated = vi.fn()
        const events = await collect(gateway(fake, { dialect: GEMINI_CUSTOM_DIALECT, onTruncated }).stream(request, new AbortController().signal))
        expect(events).toEqual([{ type: 'delta', text: 'truncated' }, { type: 'completed', truncated: true }])
        expect(onTruncated).toHaveBeenCalledTimes(1)
        expect(fake.requests).toHaveLength(1)
    })

    it.each(dialects)('%s never treats a non-2xx null body as success', async id => {
        const fake = fakeFetch(() => new Response('{"error":null}', { status: 429 }))
        const result = await observe(gateway(fake, { dialect: { ...GEMINI_STANDARD_DIALECT, id } }).stream(request, new AbortController().signal))
        expect(result.error).toMatchObject({ code: 'RATE_LIMITED', status: 429 })
        expect(result.events).toEqual([])
        expect(fake.requests).toHaveLength(1)
    })

    it.each([true, false])('suppresses late null frames after abort (body respects signal: %s)', async respectsSignal => {
        const controller = new AbortController()
        const fake = fakeFetch(() => sseResponse(fx.nullErrorDeltas, {}, { delayMs: 5, ...(respectsSignal ? { signal: controller.signal } : {}) }))
        const iterator = gateway(fake, { dialect: GEMINI_CUSTOM_DIALECT }).stream(request, controller.signal)[Symbol.asyncIterator]()
        expect((await iterator.next()).value).toEqual({ type: 'delta', text: '你好' })
        controller.abort()
        await expect(iterator.next()).rejects.toMatchObject({ name: 'AbortError' })
        expect(fake.requests).toHaveLength(1)
        expect(fake.requests[0]?.signal).toBe(controller.signal)
    })
})
