import { TEST_TRANSLATION_RUNTIME } from '../test-utils/fakes'
import { describe, expect, it, vi } from 'vitest'
import { FakePort, memoryHistory, memorySettings, memoryVocabulary, packagedCatalogs, sseFrames, streamResponse, TEST_SETTINGS } from '../test-utils/fakes'
import { handleTranslationPort } from './translation-port-handler'

const message = (text: string, actionId = 'big-bang', requestId = 'write') => ({ version: 1, type: 'translation.start', requestId, payload: { text, sourceLanguage: 'en', targetLanguage: 'ja', actionId } })

describe('Worker writing input and side effects', () => {
    it('applies the selected writing Action override and records one current identity without a word update', async () => {
        const settings = structuredClone(TEST_SETTINGS)
        const action = settings.actions.find(item => item.id === 'big-bang')!
        action.outputRenderingFormat = 'text'
        action.overrides = [{ providerId: 'p1', modelId: 'gpt-4o-mini', generationPreferences: { reasoning: { mode: 'provider-default' }, temperature: 0.2, maxOutputTokens: 256 } }]
        const fetch = vi.fn(async (_url: unknown, _init?: RequestInit) => streamResponse(sseFrames(['Story'], { usage: true }))), history = memoryHistory(), vocabulary = memoryVocabulary()
        const port = new FakePort()
        handleTranslationPort(port, { runtime: TEST_TRANSLATION_RUNTIME, settings: memorySettings(settings), catalogs: packagedCatalogs, history, vocabulary, fetch, historySurface: 'workbench' })
        port.receive(message('word'))
        expect(await port.waitForTerminal('write')).toMatchObject({ type: 'translation.completed', payload: { text: 'Story' } })
        const body: unknown = JSON.parse(vi.mocked(fetch).mock.calls[0]![1]!.body as string)
        expect(body).toMatchObject({ temperature: 0.2, max_completion_tokens: 256 })
        expect(port.posted.find(event => event.type === 'translation.resolved')).toMatchObject({ payload: { effectivePreferences: { temperature: 0.2, maxOutputTokens: 256 } } })
        expect(history.items[0]).toMatchObject({ actionId: 'big-bang', text: 'word', outputRenderingFormat: 'text', usage: { inputTokens: 5, outputTokens: 2 } })
        expect(vocabulary.items).toEqual([])
    })
    it.each(['word\nWORD', 'x'.repeat(101), Array.from({ length: 11 }, (_, i) => `term${i}`).join('\n')])('rejects malformed writing data before HTTP or either store: %j', async (text) => {
        const history = memoryHistory(), vocabulary = memoryVocabulary()
        const fetch = vi.fn(), record = vi.spyOn(history, 'record'), touch = vi.spyOn(vocabulary, 'touch'), collect = vi.spyOn(vocabulary, 'collect')
        for (const actionId of ['big-bang', 'make-sentences']) {
            const port = new FakePort()
            handleTranslationPort(port, { runtime: TEST_TRANSLATION_RUNTIME, settings: memorySettings(TEST_SETTINGS), history, vocabulary, fetch, historySurface: 'workbench' })
            port.receive(message(text, actionId))
            expect(await port.waitForTerminal('write')).toMatchObject({ type: 'translation.failed', payload: { error: { code: 'CONFIG_INVALID', reason: 'generation-input-invalid' } } })
        }
        for (const action of [fetch, record, touch, collect]) expect(action).not.toHaveBeenCalled()
    })
    it.each(['complete', 'history disabled', 'history failure', 'network failure', 'empty', 'cancelled'] as const)('keeps writing output / warning semantics and zero word writes for %s', async (outcome) => {
        const settings = structuredClone(TEST_SETTINGS)
        settings.vocabulary = { dictionaryMode: true, autoCollect: true, highlight: false }
        settings.history.enabled = outcome !== 'history disabled'
        const history = memoryHistory(), vocabulary = memoryVocabulary(), changed = vi.fn()
        await vocabulary.collect({ term: 'word', description: 'kept description', sourceLanguage: 'en', targetLanguage: 'ja' })
        const before = structuredClone(vocabulary.items)
        if (outcome === 'history failure') history.failWith = new Error('private history path')
        const collect = vi.spyOn(vocabulary, 'collect'), touch = vi.spyOn(vocabulary, 'touch'), review = vi.spyOn(vocabulary, 'review')
        let release!: (response: Response) => void
        const pending = new Promise<Response>(resolve => { release = resolve })
        const fetch = vi.fn(async () => outcome === 'cancelled' ? pending : outcome === 'network failure' ? new Response('unavailable', { status: 503 }) : streamResponse(sseFrames([outcome === 'empty' ? '' : 'Generated output'])))
        const port = new FakePort()
        handleTranslationPort(port, { runtime: TEST_TRANSLATION_RUNTIME, settings: memorySettings(settings), history, vocabulary, fetch, historySurface: 'workbench', onVocabularyChanged: changed })
        port.receive(message('word'))
        if (outcome === 'cancelled') {
            await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
            port.receive({ version: 1, type: 'translation.cancel', requestId: 'write' })
            release(streamResponse(sseFrames(['late output'])))
        }
        const terminal = await port.waitForTerminal('write')
        expect(terminal.type).toBe(outcome === 'cancelled' ? 'translation.cancelled' : outcome === 'network failure' ? 'translation.failed' : 'translation.completed')
        if (outcome === 'history failure') expect(terminal).toMatchObject({ payload: { text: 'Generated output', historyWarning: 'history-failed' } })
        expect(history.items).toHaveLength(outcome === 'complete' ? 1 : 0)
        expect(vocabulary.items).toEqual(before)
        for (const action of [collect, touch, review, changed]) expect(action).not.toHaveBeenCalled()
        expect(JSON.stringify(port.posted)).not.toContain('private history path')
    })
})
