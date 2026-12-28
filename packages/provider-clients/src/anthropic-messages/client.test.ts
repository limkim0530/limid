import type { ChatEvent } from '@limid/core'
import { describe, expect, it } from 'vitest'
import { fakeFetch, sseResponse, streamFromChunks, type FakeFetch } from '../openai-chat/test-utils/fake-fetch'
import { normalizeBaseUrl } from '../shared/normalize-base-url'
import { createAnthropicMessagesGateway } from './client'
import { ANTHROPIC_BEARER_DIALECT, ANTHROPIC_CUSTOM_DIALECT, ANTHROPIC_STANDARD_DIALECT, getAnthropicMessagesDialect } from './dialects'
import * as fx from './fixtures/sse-fixtures'
import { parseAnthropicMessagesStream } from './parse-stream'
import { profile } from '../test-utils/profile'

const request = { messages: [{ role: 'system' as const, content: 'sys' }, { role: 'user' as const, content: 'hi' }] }

async function collect(iterable: AsyncIterable<ChatEvent>): Promise<ChatEvent[]> {
    const out: ChatEvent[] = []
    for await (const event of iterable) out.push(event)
    return out
}

function parse(chunks: Uint8Array[]): Promise<ChatEvent[]> {
    return collect(parseAnthropicMessagesStream(streamFromChunks(chunks)))
}

function textOf(events: ChatEvent[]): string {
    return events.map((e) => (e.type === 'delta' ? e.text : '')).join('')
}

describe('parseAnthropicMessagesStream fixtures', () => {
    it('english deltas with usage from message_start and message_delta', async () => {
        const events = await parse(fx.englishDeltas)
        expect(textOf(events)).toBe('Hello, world')
        expect(events.at(-1)).toEqual({ type: 'completed', usage: { inputTokens: 12, outputTokens: 3 } })
    })

    it('several events in one chunk (Chinese)', async () => {
        expect(textOf(await parse(fx.chineseMultiEventChunk))).toBe('你好，世界')
    })

    it('UTF-8 character split across chunks', async () => {
        expect(textOf(await parse(fx.utf8SplitAcrossChunks()))).toBe('世界')
    })

    it('one event split across chunks', async () => {
        expect(textOf(await parse(fx.eventSplitAcrossChunks))).toBe('split line')
    })

    it('ignores thinking and signature deltas', async () => {
        const events = await parse(fx.thinkingIgnored)
        expect(textOf(events)).toBe('answer')
        expect(JSON.stringify(events)).not.toContain('private reasoning')
    })

    it('missing message_stop is STREAM_INTERRUPTED even with partial text', async () => {
        await expect(parse(fx.abruptEnd)).rejects.toMatchObject({ code: 'STREAM_INTERRUPTED' })
    })

    it('mid-stream overloaded error is PROVIDER_UNAVAILABLE and does not leak the message', async () => {
        try {
            await parse(fx.midStreamOverloaded)
            throw new Error('expected rejection')
        } catch (error) {
            expect(error).toMatchObject({ code: 'PROVIDER_UNAVAILABLE', retryable: true })
            expect((error as Error).message).not.toContain('sk-secret')
            expect((error as Error).message).toContain('overloaded_error')
        }
    })

    it('stop_reason refusal is CONTENT_BLOCKED after the partial text was delivered', async () => {
        const seen: ChatEvent[] = []
        await expect((async () => {
            for await (const event of parseAnthropicMessagesStream(streamFromChunks(fx.refusal))) seen.push(event)
        })()).rejects.toMatchObject({ code: 'CONTENT_BLOCKED', retryable: false })
        expect(textOf(seen)).toBe('I can')
    })

    it('stop_reason max_tokens still completes and is flagged as truncated', async () => {
        const events = await parse(fx.maxTokens)
        expect(textOf(events)).toBe('truncated')
        expect(events.at(-1)).toEqual({ type: 'completed', usage: { inputTokens: 12, outputTokens: 9 }, truncated: true })
        expect((await parse(fx.englishDeltas)).at(-1)).not.toHaveProperty('truncated')
    })

    it.each(['end_turn', 'stop_sequence', 'stop', undefined])('stop_reason %s completes', async (reason) => {
        const events = await parse(fx.stoppedWith(reason))
        expect(textOf(events)).toBe('partial')
        expect(events.at(-1)).toMatchObject({ type: 'completed' })
        expect(events.at(-1)).not.toHaveProperty('truncated')
    })

    it('stop_reason model_context_window_exceeded completes as truncated', async () => {
        expect((await parse(fx.stoppedWith('model_context_window_exceeded'))).at(-1)).toMatchObject({ type: 'completed', truncated: true })
    })

    it.each(['tool_use', 'pause_turn', 'server_timeout', 'schema_enforcement_failed', 'something_new'])('stop_reason %s is an interruption after the partial text was delivered', async (reason) => {
        const seen: ChatEvent[] = []
        await expect((async () => {
            for await (const event of parseAnthropicMessagesStream(streamFromChunks(fx.stoppedWith(reason)))) seen.push(event)
        })()).rejects.toMatchObject({ code: 'STREAM_INTERRUPTED', reason: 'stream-stopped', retryable: true })
        expect(textOf(seen)).toBe('partial')
    })

    it('malformed JSON is STREAM_INTERRUPTED', async () => {
        await expect(parse(fx.malformedJson)).rejects.toMatchObject({ code: 'STREAM_INTERRUPTED' })
    })
})

function gateway(fake: FakeFetch, overrides: Partial<Parameters<typeof createAnthropicMessagesGateway>[0]> = {}) {
    return createAnthropicMessagesGateway({
        fetch: fake.fetch,
        dialect: ANTHROPIC_STANDARD_DIALECT,
        baseUrl: normalizeBaseUrl('https://api.anthropic.com').url,
        apiKey: 'sk-ant-test',
        model: 'claude-opus-5',
        capabilities: profile('anthropic-messages', 'claude-opus-5'),
        preferences: { reasoning: { mode: 'provider-default' } },
        ...overrides,
    })
}

describe('createAnthropicMessagesGateway', () => {
    it('posts to /v1/messages with the version header and streams deltas', async () => {
        const fake = fakeFetch(() => sseResponse(fx.englishDeltas))
        const events = await collect(gateway(fake).stream(request, new AbortController().signal))
        expect(textOf(events)).toBe('Hello, world')
        const sent = fake.requests[0]
        expect(sent?.url).toBe('https://api.anthropic.com/v1/messages')
        expect(sent?.method).toBe('POST')
        expect(sent?.headers['x-api-key']).toBe('sk-ant-test')
        expect(sent?.headers['anthropic-version']).toBe('2023-06-01')
        expect(sent?.headers.Accept).toBe('text/event-stream')
        expect(sent?.body).toEqual({ model: 'claude-opus-5', max_tokens: 128_000, stream: true, system: 'sys', messages: [{ role: 'user', content: 'hi' }] })
        expect(JSON.stringify(sent?.body)).not.toContain('sk-ant-test')
    })

    it('the Bearer dialect sends Authorization instead of x-api-key and keeps the version header', async () => {
        const base = normalizeBaseUrl('https://gateway.example/anthropic').url
        expect(ANTHROPIC_BEARER_DIALECT.endpoint(base).toString()).toBe('https://gateway.example/anthropic/v1/messages')
        expect(ANTHROPIC_BEARER_DIALECT.headers('gw-key')).toEqual({ Authorization: 'Bearer gw-key', 'anthropic-version': '2023-06-01' })
        expect(ANTHROPIC_BEARER_DIALECT.headers('')).toEqual({ 'anthropic-version': '2023-06-01' })
        expect(ANTHROPIC_CUSTOM_DIALECT.headers('gw-key')).toEqual({ 'x-api-key': 'gw-key', 'anthropic-version': '2023-06-01' })
        expect(getAnthropicMessagesDialect('custom-bearer')).toBe(ANTHROPIC_BEARER_DIALECT)
        expect(getAnthropicMessagesDialect('custom')).toBe(ANTHROPIC_CUSTOM_DIALECT)
        expect(getAnthropicMessagesDialect('standard')).toBe(ANTHROPIC_STANDARD_DIALECT)

        const fake = fakeFetch(() => sseResponse(fx.englishDeltas))
        const events = await collect(gateway(fake, { dialect: ANTHROPIC_BEARER_DIALECT, baseUrl: base }).stream(request, new AbortController().signal))
        expect(textOf(events)).toBe('Hello, world')
        const sent = fake.requests[0]
        expect(sent?.url).toBe('https://gateway.example/anthropic/v1/messages')
        expect(sent?.headers.Authorization).toBe('Bearer sk-ant-test')
        expect(sent?.headers['x-api-key']).toBeUndefined()
        expect(sent?.headers['anthropic-version']).toBe('2023-06-01')
    })

    it('a Google-shaped 400 or an HTML body is reported as an endpoint mismatch, not a rejected request', async () => {
        const googleBody = JSON.stringify({ error: { code: 400, message: 'Invalid JSON payload received. Unknown name "max_tokens": Cannot find field.', status: 'INVALID_ARGUMENT' } })
        const google = fakeFetch(() => new Response(googleBody, { status: 400, headers: { 'content-type': 'application/json' } }))
        await expect(collect(gateway(google).stream(request, new AbortController().signal))).rejects.toMatchObject({ code: 'CONFIG_INVALID', reason: 'endpoint-protocol-mismatch' })
        const page = fakeFetch(() => new Response('<!doctype html><html><body>Welcome</body></html>', { status: 200, headers: { 'content-type': 'text/html' } }))
        await expect(collect(gateway(page).stream(request, new AbortController().signal))).rejects.toMatchObject({ code: 'CONFIG_INVALID', reason: 'endpoint-not-api' })
        // An HTML body served as an event stream is caught before the parser sees it.
        const disguised = fakeFetch(() => sseResponse([new TextEncoder().encode('<html><body>Proxy</body></html>')]))
        await expect(collect(gateway(disguised).stream(request, new AbortController().signal))).rejects.toMatchObject({ code: 'CONFIG_INVALID', reason: 'endpoint-not-api' })
    })

    it('maps 401 / 429 / 529 / 400 without parsing a stream', async () => {
        const cases: [number, string, Record<string, string>, Record<string, unknown>][] = [
            [401, fx.unauthorizedBody, {}, { code: 'AUTH_INVALID', status: 401 }],
            [429, fx.rateLimitedBody, { 'retry-after': '4' }, { code: 'RATE_LIMITED', retryable: true }],
            [529, fx.overloadedBody, {}, { code: 'PROVIDER_UNAVAILABLE', retryable: true }],
            [400, fx.invalidRequestBody, {}, { code: 'CONFIG_INVALID' }],
        ]
        for (const [status, body, headers, expected] of cases) {
            const fake = fakeFetch(() => new Response(body, { status, headers }))
            await expect(collect(gateway(fake).stream(request, new AbortController().signal)), String(status)).rejects.toMatchObject(expected)
        }
        const fake = fakeFetch(() => new Response(fx.unauthorizedBody, { status: 401 }))
        const error = await collect(gateway(fake).stream(request, new AbortController().signal)).catch((reason: unknown) => reason)
        expect((error as Error).message).not.toContain('sk-abc')
    })

    it('rethrows AbortError when cancelled mid-stream and passes the signal to fetch', async () => {
        const controller = new AbortController()
        const fake = fakeFetch(() => sseResponse(fx.abruptEnd, {}, { delayMs: 5, signal: controller.signal }))
        const iterator = gateway(fake).stream(request, controller.signal)[Symbol.asyncIterator]()
        await iterator.next()
        controller.abort()
        await expect(iterator.next()).rejects.toMatchObject({ name: 'AbortError' })
        expect(fake.requests[0]?.signal).toBe(controller.signal)
    })

    it('reports compile results through onCompiled and onWarnings', async () => {
        const fake = fakeFetch(() => sseResponse(fx.englishDeltas))
        const warnings: unknown[] = []
        let effective: unknown
        await collect(gateway(fake, {
            preferences: { reasoning: { mode: 'effort', value: 'high' }, temperature: 0.3 },
            onWarnings: (w) => warnings.push(...w),
            onCompiled: (result) => { effective = result.effectivePreferences },
        }).stream(request, new AbortController().signal))
        expect(warnings).toEqual([expect.objectContaining({ field: 'temperature' })])
        expect(effective).toEqual({ reasoning: { mode: 'effort', value: 'high' } })
        expect(fake.requests[0]?.body).toMatchObject({ thinking: { type: 'adaptive' }, output_config: { effort: 'high' } })
        expect(fake.requests[0]?.body).not.toHaveProperty('temperature')
    })
})
