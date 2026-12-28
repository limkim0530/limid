import { TranslationError, type ChatEvent } from '@limid/core'
import { describe, expect, it } from 'vitest'
import { createOpenAIChatGateway } from './client'
import { STANDARD_DIALECT } from './dialects'
import * as fx from './fixtures/sse-fixtures'
import { normalizeBaseUrl } from './normalize-base-url'
import { fakeFetch, sseResponse, type FakeFetch } from './test-utils/fake-fetch'
import { profile } from '../test-utils/profile'

const request = { messages: [{ role: 'user' as const, content: 'hi' }] }

function gateway(fake: FakeFetch, overrides: Partial<Parameters<typeof createOpenAIChatGateway>[0]> = {}) {
    return createOpenAIChatGateway({
        fetch: fake.fetch,
        dialect: STANDARD_DIALECT,
        baseUrl: normalizeBaseUrl('https://api.openai.com/v1').url,
        apiKey: 'sk-test',
        model: 'gpt-4o-mini',
        capabilities: profile('openai-chat', 'gpt-4o-mini'),
        preferences: { reasoning: { mode: 'provider-default' } },
        ...overrides,
    })
}

async function collect(iterable: AsyncIterable<ChatEvent>): Promise<ChatEvent[]> {
    const out: ChatEvent[] = []
    for await (const event of iterable) {
        out.push(event)
    }
    return out
}

describe('createOpenAIChatGateway', () => {
    it('posts the compiled body with auth header and streams deltas', async () => {
        const fake = fakeFetch(() => sseResponse(fx.englishDeltas))
        const events = await collect(gateway(fake).stream(request, new AbortController().signal))
        expect(events.filter((e) => e.type === 'delta').length).toBe(3)
        expect(events.at(-1)).toEqual({ type: 'completed', usage: { inputTokens: 12, outputTokens: 3 } })

        const sent = fake.requests[0]
        expect(sent?.url).toBe('https://api.openai.com/v1/chat/completions')
        expect(sent?.method).toBe('POST')
        expect(sent?.headers.Authorization).toBe('Bearer sk-test')
        expect(sent?.headers.Accept).toBe('text/event-stream')
        expect(sent?.body).toEqual({
            model: 'gpt-4o-mini',
            stream: true,
            stream_options: { include_usage: true },
            messages: request.messages,
        })
    })

    it('maps 401 to AUTH_INVALID and never parses the body as a stream', async () => {
        const fake = fakeFetch(() => new Response(fx.unauthorizedBody, { status: 401 }))
        await expect(collect(gateway(fake).stream(request, new AbortController().signal))).rejects.toMatchObject({
            code: 'AUTH_INVALID',
            status: 401,
        })
    })

    it('maps 429 with Retry-After', async () => {
        const fake = fakeFetch(() => new Response(fx.rateLimitedBody, { status: 429, headers: { 'retry-after': '2' } }))
        await expect(collect(gateway(fake).stream(request, new AbortController().signal))).rejects.toMatchObject({
            code: 'RATE_LIMITED',
            retryable: true,
        })
    })

    it('keeps the reason when the caller\'s fetch refuses the request', async () => {
        const refusal = new TranslationError('CONFIG_INVALID', 'Not agreed.', { reason: 'consent-required' })
        const fake = fakeFetch(() => { throw refusal })
        await expect(collect(gateway(fake).stream(request, new AbortController().signal))).rejects.toBe(refusal)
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
        expect(fake.requests.length).toBe(1)
        expect(fake.requests[0]?.signal?.aborted).toBe(true)
    })

    it('reports compile warnings through onWarnings and still sends a clean body', async () => {
        const fake = fakeFetch(() => sseResponse(fx.englishDeltas))
        const warnings: unknown[] = []
        const g = gateway(fake, {
            preferences: { reasoning: { mode: 'effort', value: 'high' }, temperature: 0.3 },
            onWarnings: (w) => warnings.push(...w),
        })
        await collect(g.stream(request, new AbortController().signal))
        expect(warnings.length).toBe(1)
        expect(fake.requests[0]?.body).not.toHaveProperty('reasoning_effort')
        expect(fake.requests[0]?.body).toHaveProperty('temperature', 0.3)
    })

    it('does not include the API key anywhere in the body', async () => {
        const fake = fakeFetch(() => sseResponse(fx.englishDeltas))
        await collect(gateway(fake).stream(request, new AbortController().signal))
        expect(JSON.stringify(fake.requests[0]?.body)).not.toContain('sk-test')
    })
})
