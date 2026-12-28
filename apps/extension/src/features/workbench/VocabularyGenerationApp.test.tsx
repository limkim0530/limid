import { readPageControlOptions, choosePageControl } from '../../test-utils/page-controls'
import { projectWorkbenchSettings, type Handoff, type HistoryItemV1, type VocabularyGenerationWord, type WorkbenchSnapshot } from '@limid/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App, type AppProps } from '../../../entrypoints/sidepanel/App'
import { createVocabularyClient } from '../../platform/chrome/runtime/vocabulary-client'
import { createWorkbenchClient } from '../../platform/chrome/runtime/workbench-client'
import type { TranslationStreamHandlers } from '../../platform/chrome/runtime/translation-port-client'
import { failOpenSitePolicy } from '../../platform/chrome/runtime/runtime-request-client'
import { deferred, vocabularyItem, type Deferred } from '../../test-utils/vocabulary'
import { TEST_SETTINGS } from '../../test-utils/fakes'
import { lexMarkdown } from '../markdown/lex-markdown'

const original: WorkbenchSnapshot = { text: 'The original bank stands beside the river.', result: 'Original result', status: 'completed', outputRenderingFormat: 'text', resultTruncated: true, sourceLanguage: 'en', targetLanguage: 'ja', providerId: 'p1', modelId: 'gpt-4o-mini', actionId: 'translate' }
let root: Root, element: HTMLDivElement, props: AppProps
let configuration: ReturnType<typeof projectWorkbenchSettings>
let snapshot: WorkbenchSnapshot
let reads: Deferred<unknown>[]
let inputs: Parameters<AppProps['translation']['start']>[0][]
let handlers: TranslationStreamHandlers[]
let saves: WorkbenchSnapshot[]
let words: ReturnType<typeof vocabularyItem>[]
let history: HistoryItemV1[]
let listeners: Set<(changes: Record<string, chrome.storage.StorageChange>, area: string) => void>
let wordWrites: string[]
let taking: Deferred<unknown> | undefined
function client() {
    return createVocabularyClient(async request => {
        if (request.type === 'vocabulary.generation.words') { const pending = deferred<unknown>(); reads.push(pending); return pending.promise }
        if (request.type === 'vocabulary.list') return { version: 1, type: 'vocabulary.page', payload: { items: words, truncated: false } }
        if (request.type === 'vocabulary.stats') return { version: 1, type: 'vocabulary.stats', payload: { count: words.length } }
        if (request.type === 'vocabulary.lookup') return { version: 1, type: 'vocabulary.lookup', payload: {} }
        wordWrites.push(request.type)
        return { version: 1, type: 'ok' }
    })
}
function workbench() {
    return createWorkbenchClient(async request => {
        if (request.type === 'workbench.settings.get') return { version: 1, type: 'workbench.settings', payload: configuration }
        if (request.type === 'workbench.handoff.consume' && taking) return taking.promise
        if (request.type === 'workbench.session.save') { snapshot = structuredClone(request.payload); saves.push(snapshot) }
        return { version: 1, type: 'workbench.session', payload: { schemaVersion: 2, draft: snapshot } }
    })
}
function translation(): AppProps['translation'] {
    // This stand-in has no stale-event protection; the real App/session/useTranslation must reject old handlers.
    return { start: (input, callbacks) => { inputs.push(structuredClone(input)); handlers.push(callbacks); return { requestId: String(inputs.length), cancel: vi.fn() } }, dispose: vi.fn() }
}
beforeEach(() => {
    vi.stubGlobal('__limidMarkdownLexer__', { lex: lexMarkdown })
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    configuration = projectWorkbenchSettings(TEST_SETTINGS)
    configuration.appearance = { ...configuration.appearance, language: 'en', theme: 'light' }
    configuration.rendering.markdown = false
    snapshot = structuredClone(original)
    reads = []; inputs = []; handlers = []; saves = []; history = []; wordWrites = []; listeners = new Set(); taking = undefined
    words = Array.from({ length: 12 }, (_, i) => ({ ...vocabularyItem(`saved-${i}`), term: `learned ${i}`, dedupeKey: i.toString(16).padStart(64, '0') }))
    vi.stubGlobal('chrome', { windows: { getCurrent: async () => ({ id: 1 }) }, storage: { onChanged: { addListener: (fn: typeof listeners extends Set<infer T> ? T : never) => listeners.add(fn), removeListener: (fn: typeof listeners extends Set<infer T> ? T : never) => listeners.delete(fn) } } })
    props = {
        workbench: workbench(), vocabulary: client(), translation: translation(),
        runtime: { getSettingsProjection: vi.fn(), getSitePolicy: async () => failOpenSitePolicy(), openOptions: vi.fn(), startRegionCapture: vi.fn(), setCardPosition: vi.fn() },
        history: { list: async () => ({ items: history, truncated: false }), stats: async () => ({ count: history.length, favoriteCount: 0 }), count: async () => history.length, setFavorite: vi.fn(), remove: vi.fn(), clear: vi.fn(), subscribe: () => () => undefined },
        speech: { available: true, voices: async () => [], cancel: vi.fn(), speak: vi.fn(async () => undefined) }, uiLanguage: 'en',
    }
    element = document.createElement('div'); document.body.append(element); root = createRoot(element)
})
afterEach(async () => { await act(async () => root.unmount()); element.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks() })
const render = async () => { await act(async () => root.render(<App {...props} />)) }
function button(text: string): HTMLButtonElement {
    const node = [...element.querySelectorAll('button')].find(item => (item.getAttribute('aria-label') ?? item.textContent?.trim()) === text)
    if (!node) throw new Error(`Missing button: ${text}`)
    return node
}
const click = async (text: string) => { await act(async () => button(text).click()) }
function retained(node: HTMLElement, event = 'onClick'): () => void {
    const key = Object.keys(node).find(key => key.startsWith('__reactProps'))!
    return (node as unknown as Record<string, Record<string, () => void>>)[key]![event]!
}
async function choose(label: string, value: string) {
    await act(async () => {
        if (label === 'Writing task') element.querySelector<HTMLInputElement>(`.generation-fields input[type="radio"][value="${value}"]`)!.click()
        else { const field = element.querySelector<HTMLButtonElement>(`button[role="combobox"][aria-label="${label}"]`)!; choosePageControl(field, value) }
    })
}
async function fill(value: string) {
    await act(async () => { const field = element.querySelector('textarea')!; Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, value); field.dispatchEvent(new Event('input', { bubbles: true })) })
}
const projection = (): VocabularyGenerationWord[] => words.slice(0, 10).map(({ id, term, sourceLanguage, reviewCount }) => ({ id, term, sourceLanguage, reviewCount }))
async function settle(index = reads.length - 1, items = projection()) { await act(async () => reads[index]!.resolve({ version: 1, type: 'vocabulary.generation.words', payload: { items } })) }
async function openPreview() { await click('Vocabulary'); await click('Write with vocabulary'); await settle() }
async function notify(area = 'session') { await act(async () => { for (const listener of listeners) listener(area === 'local' ? { settings: { newValue: configuration } } : { 'vocabulary.revision': { newValue: 'changed' } }, area) }) }
async function finish(text = 'Writing result', index = handlers.length - 1) {
    await act(async () => { handlers[index]!.onResolved?.({ language: { targetLanguage: 'zh-Hans', sourceKind: 'unknown' as const }, providerId: 'p1', modelId: 'gpt-4o-mini', actionId: inputs[index]!.actionId!, outputRenderingFormat: 'markdown', effectivePreferences: { reasoning: { mode: 'provider-default' } }, warnings: [] }); handlers[index]!.onCompleted({ text, historyId: 'written', truncated: true, usage: { inputTokens: 5, outputTokens: 3 } }) })
}

describe('actual vocabulary generation acceptance and restoration', () => {
    it('localizes the six actual Panel options without changing selection, raw results or custom names', async () => {
        configuration.actions.push({ id: 'constructor', name: 'Big Bang' })
        await render()
        await act(async () => element.querySelector<HTMLButtonElement>('.task-options-trigger')!.click())
        const select = element.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="Action"]')!
        expect(readPageControlOptions(select)).toEqual(['Translate', 'Polish', 'Summarize', 'Analyze', 'Big Bang', 'Make Sentences', 'Big Bang'])
        select.focus()
        configuration = { ...configuration, revision: configuration.revision + 1, appearance: { ...configuration.appearance, language: 'zh-CN' } }
        await notify('local')
        expect(readPageControlOptions(select)).toEqual(['翻译', '润色', '总结', '分析', '趣味短文', '逐词造句', 'Big Bang'])
        expect(select.value).toBe('translate')
        expect(document.activeElement).toBe(select)
        expect(element.textContent).toContain('Original result')
        expect(inputs).toHaveLength(0)
        expect(wordWrites).toHaveLength(0)
    })
    it('updates the current writing preview name after a saved language change without new reads or requests', async () => {
        await render(); await openPreview()
        expect(element.textContent).toContain('Action: Big Bang')
        await choose('Writing task', 'make-sentences')
        expect(element.textContent).toContain('Action: Make Sentences')
        const readCount = reads.length
        configuration = { ...configuration, revision: configuration.revision + 1, appearance: { ...configuration.appearance, language: 'zh-CN' } }
        await notify('local')
        expect(element.textContent).toContain('动作：逐词造句')
        expect(reads).toHaveLength(readCount)
        expect(inputs).toHaveLength(0)
        expect(wordWrites).toHaveLength(0)
    })
    it('reads only on explicit open, directly accepts once and restores both complete tasks', async () => {
        await render(); expect(reads).toHaveLength(0)
        await openPreview(); expect(reads).toHaveLength(1)
        await choose('Writing language', 'ja')
        const generate = retained(button('Generate'))
        await act(async () => { generate(); generate() })
        expect(element.querySelector('.generation-confirmation')).toBeNull()
        expect(inputs).toHaveLength(1)
        expect(inputs[0]).toEqual({ text: projection().map(item => item.term).join('\n'), sourceLanguage: 'en', targetLanguage: 'ja', providerId: 'p1', modelId: 'gpt-4o-mini', actionId: 'big-bang' })
        expect(document.activeElement).toBe(element.querySelector('.result-panel h2'))
        await finish(); await click('Back')
        expect(element.querySelector('textarea')?.value).toBe(original.text)
        expect(element.querySelector('.translation-result')?.textContent).toBe(original.result)
        expect(element.textContent).toContain('Result format: Plain text')
        await click('Forward')
        expect(element.querySelector('textarea')?.value).toBe(inputs[0]!.text)
        expect(element.querySelector('.translation-result')?.textContent).toBe('Writing result')
        expect(inputs).toHaveLength(1); expect(wordWrites).toEqual([])
        expect(vi.spyOn(props.speech, 'speak')).not.toHaveBeenCalled()
    })
    it.each(['big-bang', 'make-sentences'])('accepts %s on an empty workspace without a confirmation or empty back target', async (actionId) => {
        snapshot = { ...original, text: '', result: '', status: 'idle' }
        await render(); await openPreview(); await choose('Writing task', actionId); await click('Generate')
        expect(inputs).toHaveLength(1)
        expect(inputs[0]!.actionId).toBe(actionId)
        expect(element.querySelector('.generation-confirmation')).toBeNull()
        expect(button('Back').disabled).toBe(true)
    })
    it.each(['selection', 'configuration', 'vocabulary client', 'workbench client', 'translation client', 'view', 'pagehide'])('retires a retained Generate handler on %s change and rejects its retained handler', async (change) => {
        await render(); await openPreview()
        const confirm = retained(button('Generate'))
        if (change === 'selection') await act(async () => element.querySelector<HTMLInputElement>('.generation-word input')!.click())
        if (change === 'configuration') { configuration = { ...configuration, revision: configuration.revision + 1, actions: configuration.actions.filter(item => item.id !== 'big-bang') }; await notify('local') }
        if (change === 'vocabulary client') { props.vocabulary = client(); await render() }
        if (change === 'workbench client') { props.workbench = workbench(); await render() }
        if (change === 'translation client') { props.translation = translation(); await render() }
        if (change === 'view') await click('Translate workspace')
        if (change === 'pagehide') await act(async () => window.dispatchEvent(new Event('pagehide')))
        await act(async () => confirm())
        expect(inputs).toHaveLength(0)
        await click('Translate workspace')
        expect(element.querySelector('textarea')?.value).toBe(original.text)
        expect(element.querySelector('.translation-result')?.textContent).toBe(original.result)
        expect(wordWrites).toEqual([])
    })
    it('rejects an old Generate handler during a synchronous composition event before rendering', async () => {
        await render()
        const composing = retained(element.querySelector('textarea')!, 'onCompositionStart')
        await openPreview()
        const confirm = retained(button('Generate'))
        await act(async () => { composing(); confirm() })
        expect(inputs).toHaveLength(0)
        await click('Translate workspace')
        expect(element.querySelector('textarea')?.value).toBe(original.text)
    })
    it('rejects the current Generate handler while an actual handoff consume owns the workspace', async () => {
        await render(); await openPreview()
        const confirm = retained(button('Generate'))
        const received: Handoff = { id: 'incoming', createdAt: 1, snapshot: { ...original, text: 'Received task', result: 'Received result' } }
        taking = deferred<unknown>()
        await act(async () => { for (const listener of listeners) listener({ 'workbench.window.1': { newValue: { schemaVersion: 2, pending: received } } }, 'session') })
        await act(async () => confirm())
        expect(inputs).toHaveLength(0)
        await act(async () => taking!.resolve({ version: 1, type: 'workbench.session', consumed: true, payload: { schemaVersion: 2, draft: received.snapshot } }))
        expect(element.querySelector('textarea')?.value).toBe('Received task')
        expect(element.querySelector('.translation-result')?.textContent).toBe('Received result')
        expect(inputs).toHaveLength(0)
    })
    it('keeps a stale displayed selection after deletion and sends that visible snapshot without recreating words', async () => {
        await render(); await openPreview()
        const before = projection()
        await choose('Writing task', 'make-sentences'); await choose('Writing language', 'fr')
        words = []; await notify()
        expect(reads).toHaveLength(1)
        expect(element.textContent).toContain('Vocabulary changed. Your selection is kept')
        expect(element.querySelectorAll('.generation-word')).toHaveLength(10)
        await click('Generate')
        expect(inputs[0]).toMatchObject({ text: before.map(item => item.term).join('\n'), actionId: 'make-sentences', targetLanguage: 'fr' })
        await finish()
        expect(words).toEqual([]); expect(wordWrites).toEqual([])
    })
    it.each(['success', 'failure'])('ignores a cancelled real-client read and its late %s while a newer request is loading', async (outcome) => {
        await render(); await click('Vocabulary'); await click('Write with vocabulary')
        await click('Cancel reading'); await click('Refresh terms')
        await act(async () => { if (outcome === 'success') reads[0]!.resolve({ version: 1, type: 'vocabulary.generation.words', payload: { items: [{ id: 'old', term: 'old', sourceLanguage: 'en', reviewCount: 0 }] } }); else reads[0]!.reject(new Error('old private error')) })
        expect(element.querySelector('.vocabulary-generation')?.getAttribute('aria-busy')).toBe('true')
        expect(element.textContent).not.toContain('old private error')
        await settle(1)
        expect(element.querySelectorAll('.generation-word')).toHaveLength(10)
        expect(inputs).toHaveLength(0)
        await click('Close preview')
        expect(document.activeElement).toBe(button('Write with vocabulary'))
    })
    it('ends a pending real-client read on notification and waits for an explicit refresh', async () => {
        await render(); await click('Vocabulary'); await click('Write with vocabulary'); await notify()
        expect(element.querySelector('.vocabulary-generation')?.getAttribute('aria-busy')).toBe('false')
        expect(reads).toHaveLength(1)
        await settle(0)
        expect(element.querySelectorAll('.generation-word')).toHaveLength(0)
        await click('Refresh terms'); await settle(1)
        expect(element.querySelectorAll('.generation-word')).toHaveLength(10)
    })
    it('disables zero selections, empty words, missing actions and a busy primary task without extra requests', async () => {
        await render(); await openPreview()
        await act(async () => { for (const checkbox of element.querySelectorAll<HTMLInputElement>('.generation-word input')) checkbox.click() })
        expect(button('Generate').disabled).toBe(true)
        words = []; await click('Refresh terms'); await settle()
        expect(element.textContent).toContain('Save some words or phrases')
        expect(button('Generate').disabled).toBe(true)
        configuration = { ...configuration, actions: configuration.actions.filter(item => item.id !== 'big-bang') }; await notify('local')
        expect(element.textContent).toContain('This writing action is missing')
        await click('Translate workspace'); await click('Translate'); await click('Vocabulary'); await click('Write with vocabulary'); await settle()
        expect(inputs).toHaveLength(1)
        expect(button('Generate').disabled).toBe(true)
        expect(wordWrites).toEqual([])
    })
    it('validates ordinary writing input locally and retries a failure only explicitly', async () => {
        await render(); await act(async () => element.querySelector<HTMLButtonElement>('.task-options-trigger')!.click()); await choose('Action', 'big-bang'); await fill('same\nSAME'); await click('Run action')
        expect(inputs).toHaveLength(0)
        expect(element.textContent).toContain('ten distinct terms')
        await fill('word'); await click('Run action')
        expect(inputs).toHaveLength(1)
        await act(async () => handlers[0]!.onFailed({ code: 'NETWORK_FAILED', message: 'Offline', retryable: true }))
        expect(inputs).toHaveLength(1)
        await click('Retry')
        expect(inputs).toHaveLength(2)
        expect(reads).toHaveLength(0)
        expect(vi.spyOn(props.speech, 'speak')).not.toHaveBeenCalled()
    })
})
