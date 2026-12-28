import { TEST_TRANSLATION_RUNTIME } from '../test-utils/fakes'
import type { Settings } from '@limid/contracts'
import type { FetchLike } from '@limid/provider-clients/shared'
import { describe, expect, it, vi } from 'vitest'
import { FakePort, memoryHistory, memorySettings, memoryVocabulary, streamResponse, TEST_SETTINGS } from '../test-utils/fakes'
import type { DiagnosticLogger } from './diagnostics'
import { handleTranslationPort } from './translation-port-handler'

const encoder = new TextEncoder()
const frame = (value: Record<string, unknown>) => encoder.encode(`data: ${JSON.stringify(value)}\n\n`)
const candidate = (text: string, finishReason?: string) => ({ candidates: [{ content: { parts: [{ text }] }, ...(finishReason ? { finishReason } : {}) }] })
const usage = { usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 3, thoughtsTokenCount: 5 } }
const nullFrames = (finishReason = 'STOP') => [
    frame({ error: null, candidates: [{ content: { parts: [{ text: 'private-reasoning-marker', thought: true }, { text: '机缘' }] } }] }),
    frame({ error: null, ...candidate('巧合', finishReason), ...usage }),
]
const start = (requestId = 'r1') => ({ version: 1, type: 'translation.start', requestId, payload: { text: 'Serendipity', sourceLanguage: 'en', targetLanguage: 'zh-Hans' } })

function settingsFor(dialect: 'custom' | 'standard'): Settings {
    return {
        ...structuredClone(TEST_SETTINGS),
        providers: [{ id: 'p1', name: 'Gemini test', protocol: 'gemini-generate-content', dialect, baseUrl: 'https://proxy.example', apiKey: 'synthetic-secret-key', defaultModelId: 'gemini-3.8-flash', models: [{ id: 'gemini-3.8-flash', generationPreferences: { reasoning: { mode: 'provider-default' } } }] }],
        vocabulary: { dictionaryMode: true, autoCollect: true, highlight: false },
    }
}

function setup(dialect: 'custom' | 'standard', respond: (init: RequestInit | undefined) => Response = () => streamResponse(nullFrames())) {
    const settings = memorySettings(settingsFor(dialect))
    const history = memoryHistory(), vocabulary = memoryVocabulary()
    const calls: { url: string; init: RequestInit | undefined }[] = []
    const fetch: FetchLike = async (url, init) => { calls.push({ url: url.toString(), init }); return respond(init) }
    const collect = vi.spyOn(vocabulary, 'collect'), changed = vi.fn(), log = vi.fn<DiagnosticLogger>()
    const connect = () => {
        const port = new FakePort()
        handleTranslationPort(port, { runtime: TEST_TRANSLATION_RUNTIME, settings, history, vocabulary, fetch, historySurface: 'workbench', onVocabularyChanged: changed, log })
        return port
    }
    return { port: connect(), connect, settings, history, vocabulary, calls, collect, changed, log }
}

/** The tail deliberately ignores abort, exercising the actual late-event guard. */
function heldNullResponse() {
    let release!: () => void
    const wait = new Promise<void>(resolve => { release = resolve })
    const chunks = nullFrames()
    const body = new ReadableStream<Uint8Array>({
        start(controller) { controller.enqueue(chunks[0]!) },
        async pull(controller) { await wait; controller.enqueue(chunks[1]!); controller.close() },
    })
    return { response: new Response(body, { headers: { 'content-type': 'text/event-stream' } }), release }
}

describe('Gemini null-error Worker wiring', () => {
    it.each(['custom', 'standard'] as const)('uses trusted %s settings for identical bytes and bookkeeping', async dialect => {
        const test = setup(dialect)
        test.port.receive(start())
        const terminal = await test.port.waitForTerminal('r1')
        if (dialect === 'custom') {
            expect(terminal).toMatchObject({ type: 'translation.completed', payload: { text: '机缘巧合', usage: { inputTokens: 12, outputTokens: 8 } } })
            expect(test.history.items).toHaveLength(1)
            expect(test.history.items[0]).toMatchObject({ text: 'Serendipity', result: '机缘巧合', usage: { inputTokens: 12, outputTokens: 8 } })
            expect(test.vocabulary.items).toHaveLength(1)
            expect(test.vocabulary.items[0]).toMatchObject({ term: 'Serendipity', description: '机缘巧合' })
            expect(test.collect).toHaveBeenCalledTimes(1)
            expect(test.changed).toHaveBeenCalledTimes(1)
        } else {
            expect(terminal).toMatchObject({ type: 'translation.failed', payload: { error: { code: 'PROVIDER_UNAVAILABLE', status: 500 } } })
            expect(test.port.posted.some(event => event.type === 'translation.delta')).toBe(false)
            expect(test.history.items).toEqual([])
            expect(test.vocabulary.items).toEqual([])
            expect(test.collect).not.toHaveBeenCalled()
            expect(test.changed).not.toHaveBeenCalled()
        }
        expect(test.calls).toHaveLength(1)
        expect(test.calls[0]?.url).toBe('https://proxy.example/v1beta/models/gemini-3.8-flash:streamGenerateContent?alt=sse')
        expect(test.calls[0]?.init?.headers).toMatchObject({ 'x-goog-api-key': 'synthetic-secret-key' })
        const projection = JSON.stringify(test.port.posted)
        for (const privateValue of ['synthetic-secret-key', 'private-reasoning-marker', 'error":null', 'dialect']) expect(projection).not.toContain(privateValue)
    })

    it('preserves truncation, usage and exactly one success write for null MAX_TOKENS', async () => {
        const test = setup('custom', () => streamResponse(nullFrames('MAX_TOKENS')))
        test.port.receive(start())
        expect(await test.port.waitForTerminal('r1')).toMatchObject({ type: 'translation.completed', payload: { text: '机缘巧合', truncated: true, usage: { inputTokens: 12, outputTokens: 8 } } })
        expect(test.history.items).toHaveLength(1)
        expect(test.history.items[0]?.resultTruncated).toBe(true)
        expect(test.collect).toHaveBeenCalledTimes(1)
        expect(test.changed).toHaveBeenCalledTimes(1)
        expect(test.log.mock.calls.filter(([event]) => event.event === 'translation.truncated')).toHaveLength(1)
    })

    it.each([
        { name: 'prompt block', chunks: [frame({ error: null, promptFeedback: { blockReason: 'SAFETY' } })], code: 'CONTENT_BLOCKED', partial: '' },
        { name: 'SAFETY after partial', chunks: nullFrames('SAFETY'), code: 'CONTENT_BLOCKED', partial: '机缘巧合' },
        { name: 'real 503 after partial', chunks: [nullFrames()[0]!, frame({ error: { code: 503, status: 'UNAVAILABLE', message: 'private-error-marker' }, ...candidate('not delivered', 'STOP') })], code: 'PROVIDER_UNAVAILABLE', partial: '机缘' },
        { name: 'real error after STOP', chunks: [...nullFrames(), frame({ error: { code: 503, status: 'UNAVAILABLE', message: 'private-error-marker' } })], code: 'PROVIDER_UNAVAILABLE', partial: '机缘巧合' },
        { name: 'invalid key', chunks: [frame({ error: { code: 400, details: [{ reason: 'API_KEY_INVALID' }], message: 'private-error-marker' } })], code: 'AUTH_INVALID', partial: '' },
        { name: 'rate limit', chunks: [frame({ error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: 'private-error-marker' } })], code: 'RATE_LIMITED', partial: '' },
        { name: 'null only EOF', chunks: [frame({ error: null })], code: 'STREAM_INTERRUPTED', partial: '' },
        { name: 'usage only EOF', chunks: [frame({ error: null, ...usage })], code: 'STREAM_INTERRUPTED', partial: '' },
        { name: 'partial with no finish', chunks: [nullFrames()[0]!], code: 'STREAM_INTERRUPTED', partial: '机缘' },
    ])('keeps $name failed with no success history or vocabulary', async ({ chunks, code, partial }) => {
        const test = setup('custom', () => streamResponse(chunks))
        test.port.receive(start())
        expect(await test.port.waitForTerminal('r1')).toMatchObject({ type: 'translation.failed', payload: { error: { code } } })
        expect(test.port.posted.flatMap(event => event.type === 'translation.delta' ? [event.payload.text] : []).join('')).toBe(partial)
        expect(test.port.posted.some(event => event.type === 'translation.completed')).toBe(false)
        expect(test.history.items).toEqual([])
        expect(test.vocabulary.items).toEqual([])
        expect(test.collect).not.toHaveBeenCalled()
        expect(test.changed).not.toHaveBeenCalled()
        expect(test.calls).toHaveLength(1)
        expect(JSON.stringify(test.port.posted)).not.toContain('private-error-marker')
    })

    it('does not let a payload override the stored strict dialect', async () => {
        const test = setup('standard')
        test.port.receive({ ...start(), payload: { ...start().payload, dialect: 'custom', ignoreNullError: true, baseUrl: 'https://untrusted.example' } })
        expect(await test.port.waitForTerminal('r1')).toMatchObject({ type: 'translation.failed', payload: { error: { code: 'PROVIDER_UNAVAILABLE', status: 500 } } })
        expect(test.calls).toHaveLength(1)
        expect(test.calls[0]?.url).toContain('https://proxy.example/')
        expect(JSON.stringify(test.calls[0]?.init?.body)).not.toContain('ignoreNullError')
        expect(test.history.items).toEqual([])
        expect(test.vocabulary.items).toEqual([])
    })

    it('keeps an in-flight custom task separate from a new standard task after Save', async () => {
        const held = heldNullResponse()
        let requestCount = 0
        const test = setup('custom', () => ++requestCount === 1 ? held.response : streamResponse(nullFrames()))
        test.port.receive(start('old-custom'))
        await vi.waitFor(() => expect(test.port.posted.some(event => event.type === 'translation.delta')).toBe(true))
        await test.settings.save(settingsFor('standard'))
        const nextPort = test.connect()
        nextPort.receive(start('new-standard'))
        expect(await nextPort.waitForTerminal('new-standard')).toMatchObject({ type: 'translation.failed', payload: { error: { code: 'PROVIDER_UNAVAILABLE' } } })
        held.release()
        expect(await test.port.waitForTerminal('old-custom')).toMatchObject({ type: 'translation.completed', payload: { text: '机缘巧合' } })
        expect(test.calls).toHaveLength(2)
        expect(test.history.items).toHaveLength(1)
        expect(test.collect).toHaveBeenCalledTimes(1)
    })

    it('Stop retires late null data; explicit Retry uses a fresh request and one POST', async () => {
        const held = heldNullResponse()
        let count = 0
        const test = setup('custom', () => ++count === 1 ? held.response : streamResponse(nullFrames()))
        test.port.receive(start('cancelled'))
        await vi.waitFor(() => expect(test.port.posted.some(event => event.type === 'translation.delta')).toBe(true))
        test.port.receive({ version: 1, type: 'translation.cancel', requestId: 'cancelled' })
        held.release()
        expect(await test.port.waitForTerminal('cancelled')).toMatchObject({ type: 'translation.cancelled' })
        expect(test.calls[0]?.init?.signal?.aborted).toBe(true)
        expect(test.calls).toHaveLength(1)
        expect(test.history.items).toEqual([])
        expect(test.vocabulary.items).toEqual([])
        expect(test.port.posted.filter(event => event.requestId === 'cancelled' && event.type === 'translation.delta')).toHaveLength(1)
        test.port.receive(start('retry'))
        expect(await test.port.waitForTerminal('retry')).toMatchObject({ type: 'translation.completed', requestId: 'retry' })
        expect(test.calls).toHaveLength(2)
        expect(test.history.items).toHaveLength(1)
        expect(test.collect).toHaveBeenCalledTimes(1)
    })

    it('Port disconnect suppresses late null frames and all success bookkeeping', async () => {
        const held = heldNullResponse()
        const test = setup('custom', () => held.response)
        test.port.receive(start())
        await vi.waitFor(() => expect(test.port.posted.some(event => event.type === 'translation.delta')).toBe(true))
        const before = structuredClone(test.port.posted)
        test.port.disconnect()
        held.release()
        await vi.waitFor(() => expect(test.log.mock.calls.some(([event]) => event.event === 'translation.cancelled')).toBe(true))
        expect(test.calls[0]?.init?.signal?.aborted).toBe(true)
        expect(test.port.posted).toEqual(before)
        expect(test.history.items).toEqual([])
        expect(test.vocabulary.items).toEqual([])
        expect(test.collect).not.toHaveBeenCalled()
        expect(test.changed).not.toHaveBeenCalled()
        expect(test.calls).toHaveLength(1)
    })
})
