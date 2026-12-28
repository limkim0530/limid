import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TranslationStartMessageV1 } from '@limid/contracts'
import type { LanguageDetection } from '@limid/core/language'
import { TranslationError } from '@limid/core'
import { createChromeLanguageDetector } from '../platform/chrome/chrome-language-detector'
import { FakePort, fakeStorageArea, memoryHistory, memorySettings, memoryVocabulary, sseFrames, streamResponse, TEST_SETTINGS } from '../test-utils/fakes'
import { createTranslationRuntime } from './translation-runtime'
import { handleTranslationPort, type TranslationPortHandlerDeps } from './translation-port-handler'
import { createTranslationResultCache } from './translation-result-cache'

const pair = { first: 'zh-Hans', second: 'en' }
const input = (text: string, extra: Partial<TranslationStartMessageV1['payload']> = {}): TranslationStartMessageV1['payload'] => ({ text, sourceLanguage: 'auto', targetLanguage: 'auto', autoTargets: pair, actionId: 'translate', ...extra })
const message = (payload: TranslationStartMessageV1['payload'], requestId = 'r') => ({ version: 1, type: 'translation.start', requestId, payload })
function setup(dictionaryMode = true) {
    const native: { text: string; callback(value: LanguageDetection): void }[] = []
    const runtime = createTranslationRuntime(createChromeLanguageDetector((text, callback) => { native.push({ text, callback }) }))
    const settings = memorySettings({ ...TEST_SETTINGS, vocabulary: { dictionaryMode, autoCollect: true, highlight: false }, rendering: { ...TEST_SETTINGS.rendering, wordHover: true } })
    const history = memoryHistory(), vocabulary = memoryVocabulary(), bodies: { messages: { role: string; content: string }[] }[] = []
    let response = 'Fixture result'
    const fetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
        if (typeof init?.body !== 'string') throw new Error('Expected a JSON request body')
        bodies.push(JSON.parse(init.body) as typeof bodies[number])
        return streamResponse(sseFrames([response]))
    })
    const deps: TranslationPortHandlerDeps = { runtime, settings, fetch, history, vocabulary, historySurface: 'quick' }
    const port = new FakePort(); handleTranslationPort(port, deps)
    return { native, port, deps, history, vocabulary, fetch, bodies, respond: (text: string) => { response = text } }
}
const flush = () => vi.advanceTimersByTimeAsync(0)
const terminal = (port: FakePort, id = 'r') => vi.waitUntil(() => port.posted.find(event => event.requestId === id
    && (event.type === 'translation.completed' || event.type === 'translation.failed' || event.type === 'translation.cancelled')), { interval: 1, timeout: 1000 })
const resultLanguage = (port: FakePort, id = 'r') => port.posted.find(event => event.type === 'translation.resolved' && event.requestId === id)
beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('real Worker request and language bookkeeping', () => {
    it.each([['设备', 'ga', 'en', 'English'], ['device', 'sr', 'zh-Hans', 'Simplified Chinese'], ['bank', 'ceb', 'zh-Hans', 'Simplified Chinese']])(
        'uses unreliable native %s as an assumption, sends one real prompt, and saves actual targets', async (text, code, target, name) => {
            const test = setup(); test.port.receive(message(input(text))); await flush()
            expect(test.native).toHaveLength(1); expect(test.fetch).not.toHaveBeenCalled()
            test.native[0]!.callback({ isReliable: false, languages: [{ language: code, percentage: 100 }] }); await flush()
            expect(await test.port.waitForTerminal('r')).toMatchObject({ type: 'translation.completed' })
            expect(resultLanguage(test.port)).toMatchObject({ payload: { language: { targetLanguage: target, sourceKind: 'assumed' } } })
            expect(test.fetch).toHaveBeenCalledTimes(1)
            expect(test.bodies[0]?.messages[0]?.content).toContain('explained in ' + name)
            expect(test.bodies[0]?.messages[0]?.content).toContain('translations for all examples or none')
            expect(test.history.items[0]).toMatchObject({ targetLanguage: target, sourceLanguage: 'auto' })
            // The guess stays out of the prompt and history, but identifies the vocabulary entry.
            expect(test.vocabulary.items[0]).toMatchObject({ targetLanguage: target, sourceLanguage: target === 'en' ? 'zh-Hans' : 'en' })
        },
    )
    it.each([
        { sourceLanguage: 'auto', targetLanguage: 'zh-Hans', autoTargets: undefined },
        { sourceLanguage: 'zh-Hant', targetLanguage: 'auto', autoTargets: pair },
        { sourceLanguage: 'auto', targetLanguage: 'auto', autoTargets: pair, actionId: 'summarize' },
    ])('does not detect a fixed target, explicit source, or other action: %j', async extra => {
        const test = setup(false); test.port.receive(message(input('设备工作正常。', extra))); await flush()
        expect(await test.port.waitForTerminal('r')).toMatchObject({ type: 'translation.completed' })
        expect(test.native).toHaveLength(0); expect(test.fetch).toHaveBeenCalledTimes(1)
        const prompt = test.bodies[0]!.messages.map(value => value.content).join('\n')
        expect(prompt).not.toContain('English instead')
        expect(resultLanguage(test.port)).toMatchObject({ payload: { language: { targetLanguage: extra.sourceLanguage === 'zh-Hant' ? 'en' : 'zh-Hans' } } })
    })
    it('uses the full captured Chinese context and sends only a word for a preview', async () => {
        const test = setup(), text = '在这个完整的中文句子里，这台设备使用 device 这个名称。', start = text.indexOf('device')
        test.port.receive(message(input(text, { contextualLookup: { start, end: start + 6 } }))); await flush()
        expect(test.native[0]?.text).toBe(text)
        test.native[0]!.callback({ isReliable: false, languages: [{ language: 'en', percentage: 100 }] }); await flush()
        expect(resultLanguage(test.port)).toMatchObject({ payload: { language: { targetLanguage: 'en', sourceKind: 'assumed' } } })
        const sent = JSON.parse(test.bodies[0]!.messages[1]!.content) as { contextBefore: string; selectedWord: string; contextAfter: string }
        expect(sent.contextBefore + sent.selectedWord + sent.contextAfter).toBe(text)
        test.respond(JSON.stringify({ phonetic: null, meanings: [{ partOfSpeech: 'noun', definition: 'fixture definition' }] }))
        test.port.receive(message(input('device', { providerId: TEST_SETTINGS.providers[0]!.id, modelId: TEST_SETTINGS.providers[0]!.models[0]!.id, wordLookup: 'preview', settingsRevision: 0, lookupSourceLanguage: 'zh-Hans' }), 'preview')); await flush()
        expect(test.native[1]?.text).toBe('device')
        test.native[1]!.callback({ isReliable: false, languages: [{ language: 'sr', percentage: 100 }] }); await flush()
        expect(await test.port.waitForTerminal('preview')).toMatchObject({ type: 'translation.completed' })
        expect(resultLanguage(test.port, 'preview')).toMatchObject({ payload: { language: { targetLanguage: 'zh-Hans', sourceLanguage: 'en' } } })
        expect(JSON.parse(test.bodies[1]!.messages[1]!.content)).toEqual({ word: 'device' })
        expect(test.history.items).toHaveLength(1)
        // The chosen English word is not saved as a word of the surrounding Chinese text.
        expect(test.vocabulary.items).toMatchObject([{ term: 'device', sourceLanguage: 'en' }])
    })
    it('explains, records, saves and caches a result word in the result language', async () => {
        const test = setup(), cache = createTranslationResultCache(fakeStorageArea()), port = new FakePort()
        handleTranslationPort(port, { ...test.deps, translationCache: cache })
        const details = { providerId: TEST_SETTINGS.providers[0]!.id, modelId: TEST_SETTINGS.providers[0]!.models[0]!.id, targetLanguage: 'zh-Hans', autoTargets: undefined, wordLookup: 'details' as const }
        for (const lookupSourceLanguage of ['de', 'en', 'de']) {
            const id = `${lookupSourceLanguage}-${test.bodies.length}`
            port.receive(message(input('Gift', { ...details, lookupSourceLanguage }), id)); await flush()
            expect(await terminal(port, id)).toMatchObject({ type: 'translation.completed' })
            expect(resultLanguage(port, id)).toMatchObject({ payload: { language: { targetLanguage: 'zh-Hans', sourceLanguage: lookupSourceLanguage, sourceKind: 'context' } } })
        }
        expect(test.native).toHaveLength(0)
        expect(test.bodies.map(body => body.messages[0]!.content.split('\n')[0])).toEqual(['German', 'English'].map(name => expect.stringContaining(`one word in ${name}; reply with its entry, explained in Simplified Chinese`) as string))
        expect(test.history.items.map(item => item.sourceLanguage).sort()).toEqual(['de', 'en'])
        expect(test.vocabulary.items.map(item => [item.sourceLanguage, item.reviewCount])).toEqual([['de', 1], ['en', 0]])
    })
    it('waits for a late detection, keeps its captured pair, and sends one request', async () => {
        const test = setup(false); test.port.receive(message(input('Das Gerät arbeitet einwandfrei.'))); await flush()
        await test.deps.settings.save({ ...TEST_SETTINGS, translation: { sourceLanguage: 'auto', targetLanguage: 'auto', autoTargets: { first: 'fr', second: 'ja' } } })
        await vi.advanceTimersByTimeAsync(10_000); expect(test.fetch).not.toHaveBeenCalled()
        test.native[0]!.callback({ isReliable: true, languages: [{ language: 'de', percentage: 100 }] }); await flush()
        expect(await test.port.waitForTerminal('r')).toMatchObject({ type: 'translation.completed' })
        expect(resultLanguage(test.port)).toMatchObject({ payload: { language: { targetLanguage: 'zh-Hans', sourceLanguage: 'de', sourceKind: 'detected' } } })
        expect(test.native).toHaveLength(1)
        expect(test.fetch).toHaveBeenCalledTimes(1)
        expect(test.history.items[0]?.targetLanguage).toBe('zh-Hans')
    })
    it.each(['stop', 'disconnect', 'supersede'])('cancels before the native callback on %s without a provider or history write', async mode => {
        const test = setup(false); test.port.receive(message(input('设备工作正常。'))); await flush()
        if (mode === 'disconnect') test.port.disconnect()
        else test.port.receive({ version: 1, type: 'translation.cancel', requestId: 'r' })
        await flush()
        test.native[0]!.callback({ isReliable: true, languages: [{ language: 'zh', percentage: 100 }] }); await flush()
        expect(test.fetch).not.toHaveBeenCalled(); expect(test.history.items).toEqual([]); expect(test.vocabulary.items).toEqual([])
        if (mode === 'supersede') {
            test.port.receive(message(input('new text', { targetLanguage: 'en', autoTargets: undefined }), 'new')); await flush()
            expect(await test.port.waitForTerminal('new')).toMatchObject({ type: 'translation.completed' })
            expect(test.fetch).toHaveBeenCalledTimes(1)
        }
    })
    it('re-proves a source changed during detection before fetch, and does not detect a source already rejected', async () => {
        const test = setup(false), port = new FakePort(); let valid = true
        const validateSource = vi.fn(async () => { if (!valid) throw new TranslationError('CONFIG_INVALID', 'Source changed', { reason: 'frame-context-unavailable' }) })
        handleTranslationPort(port, { ...test.deps, validateSource }); port.receive(message(input('设备工作正常。'))); await flush()
        valid = false; test.native[0]!.callback({ isReliable: false, languages: [] }); await flush()
        expect(await port.waitForTerminal('r')).toMatchObject({ type: 'translation.failed', payload: { error: { reason: 'frame-context-unavailable' } } })
        expect(test.fetch).not.toHaveBeenCalled(); expect(test.history.items).toEqual([])
        const rejected = new FakePort(); handleTranslationPort(rejected, { ...test.deps, validateSource }); rejected.receive(message(input('设备'), 'rejected')); await flush()
        expect(test.native).toHaveLength(1); expect(test.fetch).not.toHaveBeenCalled()
    })
    it('shares identical final prompts across surfaces but keeps this request confidence and separates targets and Retry', async () => {
        const test = setup(false), cache = createTranslationResultCache(fakeStorageArea())
        const quick = new FakePort(); handleTranslationPort(quick, { ...test.deps, translationCache: cache })
        quick.receive(message(input('设备工作正常。'))); await flush(); test.native[0]!.callback({ isReliable: false, languages: [] }); await flush()
        expect(await terminal(quick)).toMatchObject({ type: 'translation.completed' })
        const panel = new FakePort(); handleTranslationPort(panel, { ...test.deps, historySurface: 'workbench', translationCache: cache })
        panel.receive(message(input('设备工作正常。', { targetLanguage: 'en', autoTargets: undefined }), 'same')); await flush()
        expect(await terminal(panel, 'same')).toMatchObject({ type: 'translation.completed' })
        expect(resultLanguage(panel, 'same')).toMatchObject({ payload: { language: { targetLanguage: 'en', sourceKind: 'unknown' } } })
        expect(test.fetch).toHaveBeenCalledTimes(1); expect(test.history.items).toHaveLength(1)
        panel.receive(message(input('设备工作正常。', { targetLanguage: 'zh-Hans', autoTargets: undefined }), 'different')); await flush()
        expect(await terminal(panel, 'different')).toMatchObject({ type: 'translation.completed' }); expect(test.fetch).toHaveBeenCalledTimes(2)
        panel.receive(message(input('设备工作正常。', { targetLanguage: 'en', autoTargets: undefined, forceRefresh: true }), 'retry')); await flush()
        expect(await terminal(panel, 'retry')).toMatchObject({ type: 'translation.completed' }); expect(test.fetch).toHaveBeenCalledTimes(3)
        expect(test.history.items.map(item => item.targetLanguage).sort()).toEqual(['en', 'zh-Hans'])
    })
})
