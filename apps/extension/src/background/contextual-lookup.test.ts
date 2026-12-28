import { TEST_TRANSLATION_RUNTIME } from '../test-utils/fakes'
import { describe, expect, it, vi } from 'vitest'
import { FakePort, memoryHistory, memorySettings, memoryVocabulary, packagedCatalogs, sseFrames, streamResponse, TEST_SETTINGS } from '../test-utils/fakes'
import { handleTranslationPort } from './translation-port-handler'

const text = 'The bank is open beside the river bank.'
const message = (requestId = 'context-1') => ({ version: 1, type: 'translation.start', requestId, payload: { text, sourceLanguage: 'en', targetLanguage: 'zh-Hans', actionId: 'translate', contextualLookup: { start: 4, end: 8 } } })

describe('Worker context request boundaries and bookkeeping', () => {
    it('rejects an untrusted context request before loading, network or storage', async () => {
        const port = new FakePort(), settings = memorySettings(TEST_SETTINGS), history = memoryHistory(), vocabulary = memoryVocabulary()
        const load = vi.spyOn(settings, 'load'), record = vi.spyOn(history, 'record'), touch = vi.spyOn(vocabulary, 'touch')
        const fetch = vi.fn()
        handleTranslationPort(port, { runtime: TEST_TRANSLATION_RUNTIME, settings, history, vocabulary, fetch })
        port.receive(message())
        expect(await port.waitForTerminal('context-1')).toMatchObject({ type: 'translation.failed', payload: { error: { code: 'CONFIG_INVALID', reason: 'request-invalid', retryable: false } } })
        for (const operation of [load, record, touch, fetch]) expect(operation).not.toHaveBeenCalled()
    })

    it.each([{ start: 4, end: 40_001 }, { start: 3, end: 9 }, { start: 0, end: text.length }])('rejects malformed context before loading: %j', (contextualLookup) => {
        const port = new FakePort(), settings = memorySettings(TEST_SETTINGS), load = vi.spyOn(settings, 'load'), fetch = vi.fn()
        handleTranslationPort(port, { runtime: TEST_TRANSLATION_RUNTIME, settings, fetch, historySurface: 'workbench' })
        port.receive({ ...message(), payload: { ...message().payload, contextualLookup } })
        expect(port.posted).toMatchObject([{ type: 'translation.failed', payload: { error: { reason: 'request-invalid' } } }])
        expect(load).not.toHaveBeenCalled(); expect(fetch).not.toHaveBeenCalled()
    })

    it.each([['workbench', false], ['workbench', true], ['quick', false], ['quick', true]] as const)('honors %s autoCollect=%s with dictionaryMode off and always reviews existing selected words', async (historySurface, autoCollect) => {
        const config = structuredClone(TEST_SETTINGS)
        config.vocabulary = { dictionaryMode: false, autoCollect, highlight: false }
        const port = new FakePort(), vocabulary = memoryVocabulary(), history = memoryHistory()
        const touch = vi.spyOn(vocabulary, 'touch')
        handleTranslationPort(port, { runtime: TEST_TRANSLATION_RUNTIME, settings: memorySettings(config), fetch: async () => streamResponse(sseFrames(['Context meaning'])), vocabulary, history, historySurface })
        port.receive(message())
        await port.waitForTerminal('context-1')
        expect(vocabulary.items).toHaveLength(autoCollect ? 1 : 0)
        if (!autoCollect) await vocabulary.collect({ term: 'bank', description: 'Manual meaning', sourceLanguage: 'en', targetLanguage: 'zh-Hans' })
        port.receive(message('context-2'))
        await port.waitForTerminal('context-2')
        expect(touch.mock.calls.map(([term]) => term)).toEqual(['bank', 'bank'])
        expect(vocabulary.items[0]?.reviewCount).toBe(1)
        expect(history.items).toHaveLength(1)
        expect(history.items[0]).toMatchObject({ text, contextualLookup: { start: 4, end: 8 }, surface: historySurface })
    })

    it('keeps the Translate override, a usable result and vocabulary success when History or notifications fail', async () => {
        const config = structuredClone(TEST_SETTINGS)
        config.vocabulary = { dictionaryMode: false, autoCollect: true, highlight: false }
        config.actions[0]!.overrides = [{ providerId: 'p1', modelId: 'gpt-4o-mini', generationPreferences: { reasoning: { mode: 'provider-default' }, temperature: 0.2 } }]
        const port = new FakePort(), history = memoryHistory(), vocabulary = memoryVocabulary()
        history.failWith = new Error('private history error')
        const fetch = vi.fn(async () => streamResponse(sseFrames(['Context meaning'])))
        handleTranslationPort(port, { runtime: TEST_TRANSLATION_RUNTIME, settings: memorySettings(config), catalogs: packagedCatalogs, fetch, history, vocabulary, historySurface: 'workbench', onVocabularyChanged: async () => { throw new Error('private notification error') } })
        port.receive(message())
        expect(await port.waitForTerminal('context-1')).toMatchObject({ type: 'translation.completed', payload: { text: 'Context meaning', historyWarning: 'history-failed' } })
        expect(port.posted.find((event) => event.type === 'translation.resolved')).toMatchObject({ payload: { dictionary: true, effectivePreferences: { temperature: 0.2 } } })
        expect(vocabulary.items[0]?.term).toBe('bank')
        expect(JSON.stringify(port.posted)).not.toContain('private')
    })

    it.each(['failure', 'empty', 'cancelled'] as const)('does not record history or words for a %s request', async (outcome) => {
        const port = new FakePort(), history = memoryHistory(), vocabulary = memoryVocabulary()
        const record = vi.spyOn(history, 'record'), touch = vi.spyOn(vocabulary, 'touch')
        let release!: (response: Response) => void
        const waiting = new Promise<Response>((resolve) => { release = resolve })
        const fetch = vi.fn(async () => outcome === 'cancelled' ? waiting : outcome === 'failure' ? new Response('unavailable', { status: 503 }) : streamResponse(sseFrames([''])))
        const config = { ...TEST_SETTINGS, vocabulary: { dictionaryMode: false, autoCollect: true, highlight: false } }
        handleTranslationPort(port, { runtime: TEST_TRANSLATION_RUNTIME, settings: memorySettings(config), fetch, history, vocabulary, historySurface: 'workbench' })
        port.receive(message())
        if (outcome === 'cancelled') {
            await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
            port.receive({ version: 1, type: 'translation.cancel', requestId: 'context-1' })
            release(streamResponse(sseFrames(['Too late'])))
        }
        expect(await port.waitForTerminal('context-1')).toMatchObject({ type: outcome === 'cancelled' ? 'translation.cancelled' : outcome === 'failure' ? 'translation.failed' : 'translation.completed' })
        expect(record).not.toHaveBeenCalled(); expect(touch).not.toHaveBeenCalled()
    })
})
