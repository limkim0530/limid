import { TEST_TRANSLATION_RUNTIME } from '../test-utils/fakes'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Settings } from '@limid/contracts'
import { TranslationError } from '@limid/core'
import { FakePort, memoryHistory, memorySettings, memoryVocabulary, packagedCatalogs, sseFrames, streamResponse, TEST_SETTINGS } from '../test-utils/fakes'
import { handleTranslationPort, type TranslationPortHandlerDeps } from './translation-port-handler'
import { createWordPreviewPool } from './word-preview-lifecycle'

const canonical = JSON.stringify({ phonetic: '/wɜːd/', meanings: [{ partOfSpeech: 'noun', definition: 'short meaning' }] })
const start = (requestId = 'preview', extra: Record<string, unknown> = {}) => ({ version: 1, type: 'translation.start', requestId, payload: { text: 'word', sourceLanguage: 'auto', targetLanguage: 'en', actionId: 'translate', providerId: 'p1', modelId: 'gpt-4o-mini', wordLookup: 'preview', settingsRevision: 0, ...extra } })
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(accept => { resolve = accept }); return { promise, resolve } }
function setup(extra: Partial<TranslationPortHandlerDeps> = {}, settings = { ...TEST_SETTINGS, rendering: { markdown: true, wordHover: true, lookupAutomatically: false, readLookupAloud: false } }) {
    const port = new FakePort(), history = memoryHistory(), vocabulary = memoryVocabulary(), pool = createWordPreviewPool()
    const deps: TranslationPortHandlerDeps = { runtime: TEST_TRANSLATION_RUNTIME, settings: memorySettings(settings), catalogs: packagedCatalogs, fetch: vi.fn(async () => streamResponse(sseFrames([canonical], { usage: true }))), history, vocabulary, historySurface: 'workbench', onHistoryRecorded: vi.fn(), onVocabularyChanged: vi.fn(), previewPool: pool, ...extra }
    handleTranslationPort(port, deps)
    return { port, deps, history, vocabulary, pool }
}
afterEach(() => vi.useRealTimers())

describe('isolated word preview worker branch', () => {
    it('a deadline unsubscribes settings even when load never returns', async () => {
        vi.useFakeTimers(); let listeners = 0
        const test = setup({ settings: { ...memorySettings(TEST_SETTINGS), load: () => new Promise<Settings>(() => undefined), subscribe: () => { listeners++; return () => { listeners-- } } } })
        test.port.receive(start()); expect(listeners).toBe(1); await vi.advanceTimersByTimeAsync(15_000)
        expect(listeners).toBe(0); expect(test.pool.size).toBe(0); test.port.disconnect(); expect(listeners).toBe(0)
    })
    it('validates the native source after a delayed latest-settings read, immediately before fetch', async () => {
        const current = { ...TEST_SETTINGS, rendering: { markdown: true, wordHover: true, lookupAutomatically: false, readLookupAloud: false } }, gate = deferred<Settings>()
        let reads = 0, invalidDocument = false
        const test = setup({ settings: { ...memorySettings(current), load: () => ++reads === 2 ? gate.promise : Promise.resolve(current) }, validateSource: async () => { if (invalidDocument) throw new TranslationError('UNKNOWN', 'Changed document', { reason: 'frame-context-unavailable' }) } })
        test.port.receive(start()); await vi.waitFor(() => expect(reads).toBe(2)); invalidDocument = true; gate.resolve(current)
        expect(await test.port.waitForTerminal('preview')).toMatchObject({ payload: { error: { reason: 'frame-context-unavailable' } } }); expect(test.deps.fetch).not.toHaveBeenCalled(); expect(test.pool.size).toBe(0)
    })
    it('posts resolved/text then started and one canonical result, without delta or any bookkeeping', async () => {
        const test = setup()
        const record = vi.spyOn(test.history, 'record'), touch = vi.spyOn(test.vocabulary, 'touch'), collect = vi.spyOn(test.vocabulary, 'collect')
        test.port.receive(start())
        expect(await test.port.waitForTerminal('preview')).toEqual({ version: 1, type: 'translation.completed', requestId: 'preview', payload: { text: canonical } })
        expect(test.port.posted.map(item => item.type)).toEqual(['translation.resolved', 'translation.started', 'translation.completed'])
        expect(test.port.posted[0]).toMatchObject({ payload: { outputRenderingFormat: 'text', dictionary: true, providerId: 'p1', modelId: 'gpt-4o-mini' } })
        expect(record).not.toHaveBeenCalled(); expect(touch).not.toHaveBeenCalled(); expect(collect).not.toHaveBeenCalled()
        expect(test.deps.onHistoryRecorded).not.toHaveBeenCalled(); expect(test.deps.onVocabularyChanged).not.toHaveBeenCalled()
        expect(test.pool.size).toBe(0)
        const body = JSON.parse(vi.mocked(test.deps.fetch).mock.calls[0]![1]!.body as string) as { messages: { role: string; content: string }[]; max_completion_tokens: number }
        expect(body.max_completion_tokens).toBe(1024); expect(JSON.parse(body.messages.find(message => message.role === 'user')!.content)).toEqual({ word: 'word' })
    })
    it('tells the model the language of the result the word came from', async () => {
        const test = setup(); test.port.receive(start('preview', { text: 'Gift', lookupSourceLanguage: 'de' }))
        expect(await test.port.waitForTerminal('preview')).toMatchObject({ type: 'translation.completed' })
        expect(test.port.posted[0]).toMatchObject({ payload: { language: { targetLanguage: 'en', sourceLanguage: 'de', sourceKind: 'context' } } })
        const body = JSON.parse(vi.mocked(test.deps.fetch).mock.calls[0]![1]!.body as string) as { messages: { role: string; content: string }[] }
        expect(JSON.parse(body.messages.find(message => message.role === 'user')!.content)).toEqual({ word: 'Gift', sourceLanguage: 'de' })
    })
    it.each([undefined, 'quick' as const])('refuses unsupported surface or current disabled settings before fetch: %s', async surface => {
        const test = setup({ historySurface: surface }, { ...TEST_SETTINGS, rendering: { markdown: true, wordHover: false, lookupAutomatically: false, readLookupAloud: false } })
        const load = vi.spyOn(test.deps.settings, 'load')
        test.port.receive(start())
        expect(await test.port.waitForTerminal('preview')).toMatchObject({ type: 'translation.failed', payload: { error: { reason: surface ? 'word-preview-disabled' : 'request-invalid' } } })
        expect(test.deps.fetch).not.toHaveBeenCalled()
        if (!surface) expect(load).not.toHaveBeenCalled()
    })
    it.each([{ settingsRevision: 2 }, { providerId: 'gone' }, { modelId: 'gone' }, { text: 'one-two' }])('refuses changed revisions, missing explicit targets, or invalid words: %j', async extra => {
        const test = setup(); test.port.receive(start('preview', extra)); expect(await test.port.waitForTerminal('preview')).toMatchObject({ type: 'translation.failed' }); expect(test.deps.fetch).not.toHaveBeenCalled(); expect(test.history.items).toEqual([])
    })
    it.each(['load', 'catalog', 'source', 'latest'] as const)('releases a hung %s at the total deadline and ignores its late continuation', async stage => {
        vi.useFakeTimers()
        const wait = deferred<Settings | undefined>()
        const settings = { ...TEST_SETTINGS, rendering: { markdown: true, wordHover: true, lookupAutomatically: false, readLookupAloud: false } }
        let loads = 0, entered = false
        const test = setup({
            settings: { ...memorySettings(settings), load: () => { loads += 1; if (stage === 'load' || stage === 'latest' && loads === 2) { entered = true; return wait.promise as Promise<Settings> } return Promise.resolve(structuredClone(settings)) } },
            catalogs: () => { if (stage === 'catalog') { entered = true; return wait.promise.then(() => ({})) } return Promise.resolve({}) },
            validateSource: () => { if (stage === 'source') { entered = true; return wait.promise.then(() => undefined) } return Promise.resolve() }, previewIdleTimeoutMs: 30_000,
        })
        test.port.receive(start()); await vi.advanceTimersByTimeAsync(0); expect(entered).toBe(true); expect(test.pool.size).toBe(1)
        await vi.advanceTimersByTimeAsync(20_000)
        expect(test.port.posted.at(-1)).toMatchObject({ type: 'translation.failed', payload: { error: { code: 'REQUEST_TIMEOUT', reason: 'timeout-total' } } })
        expect(test.pool.size).toBe(0)
        const before = [...test.port.posted]
        wait.resolve(stage === 'load' || stage === 'latest' ? settings : undefined)
        await vi.advanceTimersByTimeAsync(0)
        expect(test.port.posted).toEqual(before); expect(test.deps.fetch).not.toHaveBeenCalled()
    })
    it('uses the 15s idle deadline before a dependency returns', async () => {
        vi.useFakeTimers(); const test = setup({ settings: { ...memorySettings(TEST_SETTINGS), load: () => new Promise(() => undefined) } }); test.port.receive(start()); await vi.advanceTimersByTimeAsync(15_000)
        expect(test.port.posted.at(-1)).toMatchObject({ type: 'translation.failed', payload: { error: { reason: 'timeout-idle' } } }); expect(test.pool.size).toBe(0)
    })
    it('shares four slots across ports, replaces one port only, ignores duplicate ids, and disconnect releases', async () => {
        const pool = createWordPreviewPool(), settings = { ...memorySettings(TEST_SETTINGS), load: () => new Promise<Settings>(() => undefined) }
        const tests = Array.from({ length: 5 }, () => setup({ previewPool: pool, settings }))
        tests.forEach((test, index) => test.port.receive(start(`p${index}`)))
        expect(pool.size).toBe(4); expect(tests[4]!.port.posted.at(-1)).toMatchObject({ payload: { error: { reason: 'word-preview-busy' } } })
        tests[0]!.port.receive(start('p0')); expect(pool.size).toBe(4); expect(tests[0]!.port.posted).toEqual([])
        tests[0]!.port.receive(start('replacement')); expect(tests[0]!.port.posted.at(-1)).toMatchObject({ type: 'translation.cancelled', requestId: 'p0' }); expect(pool.size).toBe(4)
        tests.forEach(test => test.port.disconnect()); expect(pool.size).toBe(0)
    })
    it.each(['bad', 'fence', 'limit', 'truncated', 'closed'] as const)('fails %s output without publishing raw JSON, history, or vocabulary', async kind => {
        const text = kind === 'bad' ? '{"phonetic":null,"meanings":[{"partOfSpeech":"noun","definition":"good"},{}]}' : kind === 'fence' ? '```json\n' + canonical + '\n```' : kind === 'limit' ? 'x'.repeat(4097) : canonical
        const chunks = sseFrames([text], { finish: kind !== 'closed', done: kind !== 'closed' })
        if (kind === 'truncated') chunks[1] = new TextEncoder().encode('data: {"choices":[{"index":0,"delta":{},"finish_reason":"length"}]}\n\n')
        const test = setup({ fetch: vi.fn(async () => streamResponse(chunks)) }); test.port.receive(start())
        expect(await test.port.waitForTerminal('preview')).toMatchObject({ type: 'translation.failed' }); expect(test.port.posted.some(item => item.type === 'translation.delta')).toBe(false); expect(test.history.items).toEqual([]); expect(test.vocabulary.items).toEqual([]); expect(test.pool.size).toBe(0)
    })
    it('rechecks settings after native frame validation at the fetch boundary', async () => {
        const current = { ...TEST_SETTINGS, rendering: { markdown: true, wordHover: true, lookupAutomatically: false, readLookupAloud: false } }, settings = memorySettings(current)
        const test = setup({ settings, validateSource: async () => { await settings.save({ ...current, revision: 1 }) } })
        test.port.receive(start()); expect(await test.port.waitForTerminal('preview')).toMatchObject({ payload: { error: { reason: 'word-preview-settings-changed' } } }); expect(test.deps.fetch).not.toHaveBeenCalled()
    })
    it('rejects a changed native document with zero fetch and releases its slot', async () => {
        const test = setup({ validateSource: async () => { throw new TranslationError('UNKNOWN', 'Current frame unavailable', { reason: 'frame-context-unavailable' }) } }); test.port.receive(start())
        expect(await test.port.waitForTerminal('preview')).toMatchObject({ payload: { error: { reason: 'frame-context-unavailable' } } }); expect(test.deps.fetch).not.toHaveBeenCalled(); expect(test.pool.size).toBe(0)
    })
    it('details force dictionary and record/touch once even with ordinary dictionary mode disabled', async () => {
        const settings = { ...TEST_SETTINGS, vocabulary: { dictionaryMode: false, autoCollect: false, highlight: false } }
        const test = setup({ fetch: vi.fn(async () => streamResponse(sseFrames(['Word: word\n\nMeanings:\nfull definition']))) }, settings)
        await test.vocabulary.collect({ term: 'word', description: 'user description', sourceLanguage: 'en', targetLanguage: 'en' })
        test.port.receive(start('details', { wordLookup: 'details', settingsRevision: undefined }))
        const terminal = await test.port.waitForTerminal('details')
        expect(terminal.type).toBe('translation.completed')
        if (terminal.type === 'translation.completed') expect(typeof terminal.payload.historyId).toBe('string')
        expect(test.history.items).toHaveLength(1); expect(test.history.items[0]).toMatchObject({ wordLookup: 'details', text: 'word' }); expect(test.vocabulary.items[0]).toMatchObject({ reviewCount: 1, description: 'user description' })
    })
})
