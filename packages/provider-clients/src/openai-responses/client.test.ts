import type { ChatEvent } from '@limid/core'
import { describe, expect, it } from 'vitest'
import { fakeFetch, sseResponse, streamFromChunks, type FakeFetch } from '../openai-chat/test-utils/fake-fetch'
import { normalizeBaseUrl } from '../shared/normalize-base-url'
import { createOpenAIResponsesGateway } from './client'
import { OPENAI_RESPONSES_AZURE_DIALECT, OPENAI_RESPONSES_CUSTOM_DIALECT, OPENAI_RESPONSES_STANDARD_DIALECT } from './dialects'
import * as fx from './fixtures/sse-fixtures'
import { parseOpenAIResponsesStream } from './parse-stream'
import { profile } from '../test-utils/profile'

const request = { messages: [{ role: 'system' as const, content: 'sys' }, { role: 'user' as const, content: 'hi' }] }

async function collect(iterable: AsyncIterable<ChatEvent>): Promise<ChatEvent[]> {
    const out: ChatEvent[] = []
    for await (const event of iterable) out.push(event)
    return out
}

function parse(chunks: Uint8Array[]): Promise<ChatEvent[]> {
    return collect(parseOpenAIResponsesStream(streamFromChunks(chunks)))
}

/** Events delivered before a rejection, plus the rejection itself. */
async function parsePartial(chunks: Uint8Array[]): Promise<{ seen: ChatEvent[]; error: unknown }> {
    const seen: ChatEvent[] = []
    try {
        for await (const event of parseOpenAIResponsesStream(streamFromChunks(chunks))) seen.push(event)
        return { seen, error: undefined }
    } catch (error) {
        return { seen, error }
    }
}

function textOf(events: ChatEvent[]): string {
    return events.map((e) => (e.type === 'delta' ? e.text : '')).join('')
}

describe('parseOpenAIResponsesStream fixtures', () => {
    it('english deltas with usage from response.completed; envelope events are ignored', async () => {
        const events = await parse(fx.englishDeltas)
        expect(textOf(events)).toBe('Hello, world')
        expect(events.filter((e) => e.type === 'delta')).toHaveLength(3)
        expect(events.at(-1)).toEqual({ type: 'completed', usage: { inputTokens: 12, outputTokens: 3 } })
    })

    it('several events in one chunk (Chinese), completion without usage', async () => {
        const events = await parse(fx.chineseMultiEventChunk)
        expect(textOf(events)).toBe('你好，世界')
        expect(events.at(-1)).toEqual({ type: 'completed' })
    })

    it('UTF-8 character split across chunks', async () => {
        expect(textOf(await parse(fx.utf8SplitAcrossChunks()))).toBe('世界')
    })

    it('one event split across chunks', async () => {
        expect(textOf(await parse(fx.eventSplitAcrossChunks))).toBe('split line')
    })

    it('ignores reasoning summary, reasoning text and annotation events', async () => {
        const events = await parse(fx.reasoningIgnored)
        expect(textOf(events)).toBe('answer')
        expect(JSON.stringify(events)).not.toContain('private reasoning')
        expect(JSON.stringify(events)).not.toContain('example.com')
    })

    it('falls back to the event name when data.type is missing', async () => {
        const events = await parse(fx.typeFromEventName)
        expect(textOf(events)).toBe('named')
        expect(events.at(-1)).toEqual({ type: 'completed', usage: { inputTokens: 1, outputTokens: 1 } })
    })

    it('missing terminal event is STREAM_INTERRUPTED even with partial text', async () => {
        const { seen, error } = await parsePartial(fx.abruptEnd)
        expect(textOf(seen)).toBe('partial answer')
        expect(error).toMatchObject({ code: 'STREAM_INTERRUPTED', reason: 'stream-closed' })
    })

    it('[DONE] from a proxy ends the stream: fine after a terminal event, an interruption without one', async () => {
        expect((await parse(fx.doneAfterCompleted)).at(-1)).toMatchObject({ type: 'completed' })
        await expect(parse(fx.doneWithoutTerminal)).rejects.toMatchObject({ code: 'STREAM_INTERRUPTED', reason: 'stream-closed' })
    })

    it('stops reading after the terminal event', async () => {
        const events = await parse(fx.framesAfterCompleted)
        expect(textOf(events)).toBe('first')
        expect(events.at(-1)).toMatchObject({ type: 'completed' })
    })

    it('response.incomplete: max_output_tokens completes as truncated, content_filter is CONTENT_BLOCKED, anything else is stopped', async () => {
        const truncated = await parse(fx.incompleteMaxOutputTokens)
        expect(textOf(truncated)).toBe('truncated')
        expect(truncated.at(-1)).toEqual({ type: 'completed', usage: { inputTokens: 12, outputTokens: 9 }, truncated: true })
        expect((await parse(fx.englishDeltas)).at(-1)).not.toHaveProperty('truncated')

        const filtered = await parsePartial(fx.incompleteContentFilter)
        expect(textOf(filtered.seen)).toBe('partial')
        expect(filtered.error).toMatchObject({ code: 'CONTENT_BLOCKED', retryable: false })

        await expect(parse(fx.incompleteMaxMessages)).rejects.toMatchObject({ code: 'STREAM_INTERRUPTED', reason: 'stream-stopped' })
        await expect(parse(fx.incompleteNoReason)).rejects.toMatchObject({ code: 'STREAM_INTERRUPTED', reason: 'stream-stopped' })
    })

    it('the first refusal delta is CONTENT_BLOCKED; earlier text was delivered, the refusal text never is', async () => {
        const { seen, error } = await parsePartial(fx.refusal)
        expect(textOf(seen)).toBe('I can')
        expect(error).toMatchObject({ code: 'CONTENT_BLOCKED', retryable: false })
        expect((error as Error).message).not.toContain("can't help")
    })

    it('response.failed maps by code: rate limit, invalid prompt, server error; messages never leak', async () => {
        await expect(parse(fx.failedRateLimit)).rejects.toMatchObject({ code: 'RATE_LIMITED', retryable: true })
        await expect(parse(fx.failedInvalidPrompt)).rejects.toMatchObject({ code: 'CONTENT_BLOCKED', retryable: false })
        const { seen, error } = await parsePartial(fx.failedServerError)
        expect(textOf(seen)).toBe('before')
        expect(error).toMatchObject({ code: 'PROVIDER_UNAVAILABLE', retryable: true, reason: 'stream-error' })
        expect((error as Error).message).toContain('server_error')
        for (const chunks of [fx.failedRateLimit, fx.failedServerError]) {
            const { error: e } = await parsePartial(chunks)
            expect((e as Error).message).not.toContain('sk-secret')
        }
    })

    it('a top-level error event maps like response.failed', async () => {
        const { error } = await parsePartial(fx.topLevelError)
        expect(error).toMatchObject({ code: 'PROVIDER_UNAVAILABLE', retryable: true, reason: 'stream-error' })
        expect((error as Error).message).not.toContain('sk-secret')
        await expect(parse(fx.topLevelErrorRateLimit)).rejects.toMatchObject({ code: 'RATE_LIMITED' })
    })

    it('malformed JSON is STREAM_INTERRUPTED', async () => {
        await expect(parse(fx.malformedJson)).rejects.toMatchObject({ code: 'STREAM_INTERRUPTED', reason: 'stream-parse' })
    })
})

function gateway(fake: FakeFetch, overrides: Partial<Parameters<typeof createOpenAIResponsesGateway>[0]> = {}) {
    return createOpenAIResponsesGateway({
        fetch: fake.fetch,
        dialect: OPENAI_RESPONSES_STANDARD_DIALECT,
        baseUrl: normalizeBaseUrl('https://api.openai.com/v1').url,
        apiKey: 'sk-test',
        model: 'gpt-5.1',
        capabilities: profile('openai-responses', 'gpt-5.1'),
        preferences: { reasoning: { mode: 'provider-default' } },
        ...overrides,
    })
}

describe('createOpenAIResponsesGateway', () => {
    it('posts to /responses with Bearer auth and the stateless body, and streams deltas', async () => {
        const fake = fakeFetch(() => sseResponse(fx.englishDeltas))
        const events = await collect(gateway(fake).stream(request, new AbortController().signal))
        expect(textOf(events)).toBe('Hello, world')
        expect(events.at(-1)).toEqual({ type: 'completed', usage: { inputTokens: 12, outputTokens: 3 } })
        const sent = fake.requests[0]
        expect(sent?.url).toBe('https://api.openai.com/v1/responses')
        expect(sent?.method).toBe('POST')
        expect(sent?.headers.Authorization).toBe('Bearer sk-test')
        expect(sent?.headers.Accept).toBe('text/event-stream')
        expect(sent?.headers['Content-Type']).toBe('application/json')
        expect(sent?.body).toEqual({ model: 'gpt-5.1', stream: true, store: false, instructions: 'sys', input: [{ role: 'user', content: 'hi' }] })
        expect(JSON.stringify(sent?.body)).not.toContain('sk-test')
    })

    it('the Azure dialect sends api-key to the v1 surface; the custom dialect sends no header for an empty key', async () => {
        const azure = fakeFetch(() => sseResponse(fx.englishDeltas))
        await collect(gateway(azure, { dialect: OPENAI_RESPONSES_AZURE_DIALECT, baseUrl: normalizeBaseUrl('https://my-res.openai.azure.com/openai/v1').url, apiKey: 'az-key', model: 'my-deployment' }).stream(request, new AbortController().signal))
        expect(azure.requests[0]?.url).toBe('https://my-res.openai.azure.com/openai/v1/responses')
        expect(azure.requests[0]?.headers['api-key']).toBe('az-key')
        expect(azure.requests[0]?.headers.Authorization).toBeUndefined()
        expect(azure.requests[0]?.body).toMatchObject({ model: 'my-deployment' })

        const custom = fakeFetch(() => sseResponse(fx.englishDeltas))
        await collect(gateway(custom, { dialect: OPENAI_RESPONSES_CUSTOM_DIALECT, baseUrl: normalizeBaseUrl('http://localhost:8080').url, apiKey: '' }).stream(request, new AbortController().signal))
        expect(custom.requests[0]?.url).toBe('http://localhost:8080/responses')
        expect(custom.requests[0]?.headers.Authorization).toBeUndefined()
        expect(custom.requests[0]?.headers['api-key']).toBeUndefined()
    })

    it('maps 401 / 429 / 503 / 400 without parsing a stream and never leaks the provider message', async () => {
        const cases: [number, string, Record<string, string>, Record<string, unknown>][] = [
            [401, fx.unauthorizedBody, {}, { code: 'AUTH_INVALID', status: 401 }],
            [429, fx.rateLimitedBody, { 'retry-after': '4' }, { code: 'RATE_LIMITED', retryable: true, retryAfter: 4 }],
            [503, '', {}, { code: 'PROVIDER_UNAVAILABLE', retryable: true }],
            [400, fx.unsupportedParameterBody, {}, { code: 'CONFIG_INVALID', reason: 'request-rejected' }],
            [404, '{"error":{"message":"no such model","type":"invalid_request_error","code":"model_not_found"}}', {}, { code: 'CONFIG_INVALID', reason: 'endpoint-not-found' }],
        ]
        for (const [status, body, headers, expected] of cases) {
            const fake = fakeFetch(() => new Response(body, { status, headers }))
            await expect(collect(gateway(fake).stream(request, new AbortController().signal)), String(status)).rejects.toMatchObject(expected)
        }
        const fake = fakeFetch(() => new Response(fx.unauthorizedBody, { status: 401 }))
        const error = await collect(gateway(fake).stream(request, new AbortController().signal)).catch((reason: unknown) => reason)
        expect((error as Error).message).not.toContain('sk-abc')
    })

    it('an HTML reply or a Google-shaped 400 is an endpoint mismatch', async () => {
        const page = fakeFetch(() => new Response('<!doctype html><html><body>Welcome</body></html>', { status: 200, headers: { 'content-type': 'text/html' } }))
        await expect(collect(gateway(page).stream(request, new AbortController().signal))).rejects.toMatchObject({ code: 'CONFIG_INVALID', reason: 'endpoint-not-api' })
        const googleBody = JSON.stringify({ error: { code: 400, message: 'Invalid JSON payload received. Unknown name "input": Cannot find field.', status: 'INVALID_ARGUMENT' } })
        const google = fakeFetch(() => new Response(googleBody, { status: 400, headers: { 'content-type': 'application/json' } }))
        await expect(collect(gateway(google).stream(request, new AbortController().signal))).rejects.toMatchObject({ code: 'CONFIG_INVALID', reason: 'endpoint-protocol-mismatch' })
    })

    it('maps fetch failures to NETWORK_FAILED', async () => {
        const fake = fakeFetch(() => {
            throw new TypeError('Failed to fetch')
        })
        await expect(collect(gateway(fake).stream(request, new AbortController().signal))).rejects.toMatchObject({ code: 'NETWORK_FAILED' })
    })

    it('passes the abort signal to fetch and rethrows AbortError when cancelled mid-stream', async () => {
        const controller = new AbortController()
        const fake = fakeFetch(() => sseResponse(fx.abruptEnd, {}, { delayMs: 5, signal: controller.signal }))
        const iterator = gateway(fake).stream(request, controller.signal)[Symbol.asyncIterator]()
        const first = await iterator.next()
        expect(first.value).toEqual({ type: 'delta', text: 'partial ' })
        controller.abort()
        await expect(iterator.next()).rejects.toMatchObject({ name: 'AbortError' })
        expect(fake.requests[0]?.signal).toBe(controller.signal)
    })

    it('does not send any request when already aborted', async () => {
        const controller = new AbortController()
        controller.abort()
        const fake = fakeFetch(() => sseResponse(fx.englishDeltas))
        await expect(collect(gateway(fake).stream(request, controller.signal))).rejects.toMatchObject({ name: 'AbortError' })
        expect(fake.requests[0]?.signal?.aborted).toBe(true)
    })

    it('reports compile results through onCompiled and onWarnings, and truncation through onTruncated', async () => {
        const fake = fakeFetch(() => sseResponse(fx.incompleteMaxOutputTokens))
        const warnings: unknown[] = []
        let effective: unknown
        let truncated = 0
        const events = await collect(gateway(fake, {
            preferences: { reasoning: { mode: 'effort', value: 'high' }, temperature: 0.3 },
            onWarnings: (w) => warnings.push(...w),
            onCompiled: (result) => { effective = result.effectivePreferences },
            onTruncated: () => { truncated += 1 },
        }).stream(request, new AbortController().signal))
        expect(warnings).toEqual([expect.objectContaining({ field: 'temperature' })])
        expect(effective).toEqual({ reasoning: { mode: 'effort', value: 'high' } })
        expect(fake.requests[0]?.body).toMatchObject({ reasoning: { effort: 'high' } })
        expect(fake.requests[0]?.body).not.toHaveProperty('temperature')
        expect(events.at(-1)).toMatchObject({ type: 'completed', truncated: true })
        expect(truncated).toBe(1)
    })
})
