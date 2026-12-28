import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TranslationClientMessageV1, TranslationLanguage, TranslationWorkerMessageV1 } from '@limid/contracts'
import type { PortLike } from '../../platform/chrome/runtime/translation-port-client'
import type { SpeechOperation, SpeechViewState } from '../speech/use-speech'
import { mountWordHoverUi } from './mount-word-hover-ui'
import type { WordCollectInput } from './word-hover-api'

const canonical = JSON.stringify({ phonetic: null, meanings: [{ partOfSpeech: 'noun', definition: '<literal> short meaning' }] })
function setup(language: TranslationLanguage = { targetLanguage: 'zh-Hans', sourceKind: 'unknown' }) {
    const root = document.createElement('div'), leaf = document.createElement('span')
    leaf.dataset.aiWordText = ''
    leaf.textContent = 'word other'
    root.append(leaf); document.body.append(root)
    const listenersSpy = vi.spyOn(root, 'addEventListener')
    Object.defineProperty(document, 'caretRangeFromPoint', { configurable: true, value: (x: number) => {
        const range = document.createRange(); range.setStart(leaf.firstChild!, x); return range
    } })
    Object.defineProperty(Range.prototype, 'getClientRects', { configurable: true, value: () => [new DOMRect(0, 0, 20, 20)] })
    vi.stubGlobal('Highlight', vi.fn())
    vi.stubGlobal('CSS', { highlights: new Map() })
    const posts: TranslationClientMessageV1[] = [], listeners = new Set<(message: unknown) => void>()
    const port: PortLike = { postMessage: message => posts.push(message), disconnect: vi.fn(), onMessage: { addListener: listener => listeners.add(listener), removeListener: listener => listeners.delete(listener) }, onDisconnect: { addListener: vi.fn(), removeListener: vi.fn() } }
    vi.stubGlobal('chrome', { runtime: { connect: () => port } })
    let speech: SpeechViewState = { status: 'idle' }
    const stop = vi.fn((expected: SpeechOperation) => { if (speech.operation === expected) speech = { status: 'idle' } })
    const speak = vi.fn((target: `word:${string}`, _term: string, _language: string | undefined) => { const operation = {} as SpeechOperation; speech = { status: 'speaking', operation, target }; return operation })
    const lookupId = vi.fn(async (_term: string, _sourceLanguage: string): Promise<string | undefined> => undefined)
    const collect = vi.fn(async (_entry: WordCollectInput) => 'created-id'), forget = vi.fn(async (_id: string): Promise<void> => undefined)
    let notify!: () => void
    const openDetails = vi.fn(() => true)
    const handle = mountWordHoverUi({ owner: {}, current: () => true, root, revision: 0, providerId: 'p', modelId: 'm', targetLanguage: 'en', lookupSourceLanguage: 'de', locale: 'en', presentation: 'text',
        lookupId, collect, forget, subscribe: listener => { notify = listener; return vi.fn() },
        reader: { available: true, getState: () => speech, stop, speak }, openDetails })
    const button = (name: string) => Array.from(document.querySelectorAll<HTMLButtonElement>('.ai-word-popup button')).find(node => node.title === name)!
    const open = (term: string) => {
        const move = listenersSpy.mock.calls.find(([type]) => type === 'pointermove')![1] as EventListener
        move({ isTrusted: true, pointerType: 'mouse', composedPath: () => [leaf], clientX: leaf.textContent.indexOf(term), clientY: 5 } as unknown as PointerEvent)
        vi.advanceTimersByTime(320)
    }
    const complete = () => { const request = posts.at(-1)!; const emit = (message: TranslationWorkerMessageV1) => [...listeners].forEach(listener => listener(message)); emit({ version: 1, type: 'translation.resolved', requestId: request.requestId, payload: { language, providerId: 'p', modelId: 'm', actionId: 'translate', outputRenderingFormat: 'text', effectivePreferences: { reasoning: { mode: 'provider-default' } }, warnings: [] } }); emit({ version: 1, type: 'translation.completed', requestId: request.requestId, payload: { text: canonical } }) }
    return { root, handle, openDetails, posts, open, button, complete, lookupId, collect, forget, notify, stop, speak, setSpeech: (state: SpeechViewState) => { speech = state }, getSpeech: () => speech }
}
beforeEach(() => { vi.useFakeTimers() })
afterEach(() => {
    Reflect.deleteProperty(document, 'caretRangeFromPoint')
    Reflect.deleteProperty(Range.prototype, 'getClientRects')
    document.body.replaceChildren(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers()
})
describe('word popup owned DOM and explicit requests', () => {
    it('detached old popup controls cannot submit or mutate a new popup', () => {
        const test = setup(); test.open('word'); test.complete()
        const oldSave = test.button('Save word'), oldClose = test.button('Close')
        test.handle.dismiss(); test.open('other')
        oldSave.click(); oldClose.click()
        expect(test.collect).not.toHaveBeenCalled()
        expect(test.posts.at(-1)).toMatchObject({ payload: { text: 'other' } })
        expect(document.querySelector('.ai-word-popup h3')?.textContent).toBe('other')
        test.handle.retire()
    })
    it('mount is request-free, renders literal text and caches only this owner', async () => {
        const test = setup(); expect(test.posts).toEqual([])
        test.open('word'); expect(test.posts).toHaveLength(1); test.complete(); await Promise.resolve()
        expect(test.posts[0]).toMatchObject({ payload: { text: 'word', wordLookup: 'preview', settingsRevision: 0 } }); expect(document.querySelector('.ai-word-popup li')?.textContent).toContain('<literal>'); expect(document.querySelector('.ai-word-popup literal')).toBeNull()
        test.handle.dismiss(); test.open('word'); expect(test.posts).toHaveLength(1); expect(test.root.textContent).toBe('word other')
        test.handle.retire(); expect(document.querySelector('.ai-word-popup')).toBeNull()
    })
    it('looks up, saves, reads and opens a word in the result language, never the original text language', async () => {
        const test = setup({ targetLanguage: 'zh-Hans', sourceLanguage: 'de', sourceKind: 'context' })
        test.open('word')
        expect(test.posts[0]).toMatchObject({ payload: { sourceLanguage: 'auto', lookupSourceLanguage: 'de' } })
        test.complete(); await Promise.resolve()
        expect(test.lookupId).toHaveBeenCalledExactlyOnceWith('word', 'de')
        test.button('Save word').click(); await Promise.resolve()
        expect(test.collect).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ term: 'word', sourceLanguage: 'de', targetLanguage: 'zh-Hans' }))
        test.button('Pronounce').click()
        expect(test.speak).toHaveBeenLastCalledWith(expect.any(String), 'word', 'de')
        test.button('Open full definition').click()
        expect(test.openDetails).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ text: 'word', sourceLanguage: 'auto', lookupSourceLanguage: 'de', wordLookup: 'details' }))
        test.handle.retire()
    })
    it('leaves an undetermined word automatic and guesses only its voice', async () => {
        const test = setup(); test.open('word'); test.complete(); await Promise.resolve()
        expect(test.lookupId).toHaveBeenCalledExactlyOnceWith('word', 'auto')
        test.button('Pronounce').click()
        expect(test.speak).toHaveBeenLastCalledWith(expect.any(String), 'word', 'en')
        test.handle.retire()
    })
    it('closing an older word operation leaves a newer inline operation and failure untouched', () => {
        const test = setup(); test.open('word'); test.button('Pronounce').click()
        const previous = test.getSpeech().operation!, newer = {} as SpeechOperation
        test.setSpeech({ status: 'failed', target: 'inline:newer', operation: newer, reason: 'unknown' })
        test.handle.dismiss(); expect(test.stop).toHaveBeenCalledWith(previous); expect(test.getSpeech()).toMatchObject({ operation: newer, target: 'inline:newer' }); test.handle.retire()
    })
    it('late collect does not mark another word Saved; duplicate explicit save starts one transaction', async () => {
        const test = setup(); let resolve!: () => void
        test.collect.mockImplementation(() => new Promise<string>(accept => { resolve = () => accept('old-id') }))
        test.open('word'); test.complete(); await Promise.resolve()
        test.button('Save word').click(); test.button('Saving…').click(); expect(test.collect).toHaveBeenCalledOnce()
        test.handle.dismiss(); test.open('other'); resolve(); await Promise.resolve(); expect(test.button('Remove word')).toBeUndefined(); expect(test.root.textContent).toBe('word other'); test.handle.retire()
    })
    it('removes the collected ID once, then rechecks notifications received during removal', async () => {
        const test = setup()
        test.open('word'); test.complete(); await Promise.resolve()
        test.button('Save word').click(); await Promise.resolve()
        let release!: () => void
        test.forget.mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve }))
        test.button('Remove word').click(); test.button('Removing…').click()
        expect(test.forget).toHaveBeenCalledExactlyOnceWith('created-id')
        test.lookupId.mockResolvedValueOnce('recreated-id')
        test.notify(); test.notify()
        expect(test.lookupId).toHaveBeenCalledOnce()
        release(); await Promise.resolve(); await Promise.resolve()
        expect(test.lookupId).toHaveBeenCalledTimes(2)
        test.button('Remove word').click(); await Promise.resolve()
        expect(test.forget).toHaveBeenLastCalledWith('recreated-id')
        expect(test.button('Save word').getAttribute('aria-pressed')).toBe('false')
        test.handle.retire()
    })
    it('retries an unknown membership without writing and keeps a failed removal reversible', async () => {
        const test = setup()
        test.lookupId.mockRejectedValueOnce(new Error()).mockResolvedValueOnce('existing-id')
        test.open('word'); test.complete(); await Promise.resolve()
        test.button('Retry').click(); await Promise.resolve()
        expect(test.collect).not.toHaveBeenCalled(); expect(test.forget).not.toHaveBeenCalled()
        test.forget.mockRejectedValueOnce(new Error())
        test.button('Remove word').click(); await Promise.resolve()
        expect(test.button('Remove word').getAttribute('aria-pressed')).toBe('true')
        expect(document.querySelector('.ai-word-popup')?.textContent).toContain('Could not remove')
        test.button('Remove word').click(); await Promise.resolve()
        expect(test.forget.mock.calls).toEqual([['existing-id'], ['existing-id']])
        expect(test.button('Save word').disabled).toBe(false)
        test.handle.retire()
    })
    it('ignores a late removal after switching to another saved word', async () => {
        const test = setup()
        test.lookupId.mockResolvedValueOnce('old-id').mockResolvedValueOnce('new-id')
        test.open('word'); test.complete(); await Promise.resolve()
        let release!: () => void
        test.forget.mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve }))
        test.button('Remove word').click()
        test.handle.dismiss(); test.open('other'); test.complete(); await Promise.resolve()
        release(); await Promise.resolve()
        test.button('Remove word').click(); await Promise.resolve()
        expect(test.forget.mock.calls).toEqual([['old-id'], ['new-id']])
        test.handle.retire()
    })
})
