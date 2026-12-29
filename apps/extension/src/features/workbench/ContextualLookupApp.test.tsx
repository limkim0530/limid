import { historyItemV1Schema, projectWorkbenchSettings, type Handoff, type WorkbenchRequest, type WorkbenchSession, type WorkbenchSettings, type WorkbenchSnapshot } from '@limid/contracts'
import { act, startTransition, StrictMode, Suspense, use } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App, type AppProps } from '../../../entrypoints/sidepanel/App'
import { createWorkbenchClient } from '../../platform/chrome/runtime/workbench-client'
import type { TranslationStreamHandlers } from '../../platform/chrome/runtime/translation-port-client'
import { failOpenSitePolicy } from '../../platform/chrome/runtime/runtime-request-client'
import { memoryVocabulary, TEST_SETTINGS } from '../../test-utils/fakes'
import { mountContextualLookupUi } from '../contextual-lookup/mount-contextual-lookup-ui'
import type { ContextualLookupUiOptions, SourceLookupUiOptions } from '../contextual-lookup/contextual-lookup-ui-api'
import { captureDisplayLookup } from '../contextual-lookup/quick-display-lookup'

let lookupUiOptions: SourceLookupUiOptions[]
vi.mock('../contextual-lookup/load-contextual-lookup-ui', () => ({ loadContextualLookupUi: async () => ({ mount: (options: ContextualLookupUiOptions) => {
    // Keep the source-control proof separate from the independently mounted result mode.
    if (options.mode === 'panel') lookupUiOptions.push(options)
    const mounted = mountContextualLookupUi(options)
    return { ...mounted, update(next: ContextualLookupUiOptions) { if (next.mode === 'panel') lookupUiOptions.push(next); mounted.update(next) } }
} }) }))

const text = 'The bank lends money beside the river bank.\n<script>literal</script>'
const initial: WorkbenchSnapshot = { outputRenderingFormat: 'inherit' as const, text, sourceLanguage: 'en', targetLanguage: 'zh-Hans', providerId: 'p1', modelId: 'gpt-4o-mini', actionId: 'translate', result: 'Ordinary parent', status: 'completed', resultTruncated: false }
type Input = Parameters<AppProps['translation']['start']>[0]
type Reading = Parameters<AppProps['speech']['speak']>[0]
type Listener = (changes: Record<string, chrome.storage.StorageChange>, area: string) => void
let root: Root, element: HTMLDivElement, props: AppProps, settings: WorkbenchSettings, data: WorkbenchSession
let requests: Input[], handlers: TranslationStreamHandlers[], readings: Reading[], signals: AbortSignal[], saves: WorkbenchSnapshot[], listeners: Set<Listener>
let words: ReturnType<typeof memoryVocabulary>
let suspended: Promise<void> | undefined, suspendedRenders: number
const cancel = vi.fn()

function deferred<T>() {
    let resolve!: (value: T) => void
    const promise = new Promise<T>((done) => { resolve = done })
    return { promise, resolve }
}

beforeEach(() => {
    vi.useFakeTimers(); vi.clearAllMocks()
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    requests = []; handlers = []; readings = []; signals = []; saves = []; listeners = new Set()
    lookupUiOptions = []
    suspended = undefined; suspendedRenders = 0; words = memoryVocabulary()
    data = { schemaVersion: 2, draft: structuredClone(initial) }
    settings = { ...projectWorkbenchSettings(TEST_SETTINGS), rendering: { markdown: false, wordHover: false, lookupAutomatically: false, readLookupAloud: false }, appearance: { theme: 'light', language: 'en', fontSize: 'default', density: 'comfortable', accentColor: null } }
    vi.stubGlobal('chrome', { windows: { getCurrent: async () => ({ id: 1 }) }, storage: { onChanged: { addListener: (listener: Listener) => listeners.add(listener), removeListener: (listener: Listener) => listeners.delete(listener) } } })
    props = {
        workbench: createWorkbenchClient(async (request: WorkbenchRequest) => {
            if (request.type === 'workbench.settings.get') return { version: 1, type: 'workbench.settings', payload: settings }
            if (request.type === 'workbench.session.save') { saves.push(request.payload); data.draft = structuredClone(request.payload) }
            return { version: 1, type: 'workbench.session', payload: structuredClone(data) }
        }),
        runtime: { getSettingsProjection: vi.fn(), getSitePolicy: async () => failOpenSitePolicy(), openOptions: vi.fn(), startRegionCapture: vi.fn(), setCardPosition: vi.fn() },
        translation: { start: vi.fn<AppProps['translation']['start']>((input, callbacks) => { requests.push(input); handlers.push(callbacks); return { requestId: String(requests.length), cancel } }), dispose: vi.fn() },
        history: { list: async () => ({ items: [], truncated: false }), stats: async () => ({ count: 0, favoriteCount: 0 }), count: async () => 0, setFavorite: vi.fn(), remove: vi.fn(), clear: vi.fn(), subscribe: () => () => undefined },
        vocabulary: { lookup: vi.fn<AppProps['vocabulary']['lookup']>((term, sourceLanguage) => words.lookup(term, sourceLanguage)), collect: vi.fn<AppProps['vocabulary']['collect']>((entry) => words.collect(entry)), sample: async () => [], generationWords: async () => [], review: vi.fn(), forget: vi.fn(), list: async () => ({ items: [], truncated: false }), count: async () => words.items.length, clear: vi.fn(), subscribe: () => () => undefined },
        speech: { available: true, voices: async () => [], cancel: vi.fn(), speak: vi.fn<AppProps['speech']['speak']>((request, signal) => { readings.push(request); signals.push(signal); return new Promise<void>((resolve) => { signal.addEventListener('abort', () => resolve(), { once: true }) }) }) },
        uiLanguage: 'en',
    }
    element = document.createElement('div'); document.body.append(element); root = createRoot(element)
})
afterEach(async () => { await act(async () => { root.unmount() }); element.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers() })

function Delivery() { if (suspended) { suspendedRenders++; use(suspended) } return null }
const content = (strict = false) => {
    const tree = <Suspense fallback="Waiting for controlled render"><App {...props} /><Delivery /></Suspense>
    return strict ? <StrictMode>{tree}</StrictMode> : tree
}
const render = async (strict = false) => { await act(async () => { root.render(content(strict)) }) }
const source = () => element.querySelector<HTMLTextAreaElement>('textarea')!
const lookupButton = () => element.querySelector<HTMLButtonElement>('.lookup-submit')!
const lookupEntry = () => { const node = lookupButton(); const key = Object.keys(node).find((name) => name.startsWith('__reactProps$'))!; return (Reflect.get(node, key) as { onClick: () => void }).onClick }
const button = (name: string) => { const node = [...element.querySelectorAll('button')].find(node => { const label = (node.getAttribute('aria-label') ?? node.textContent?.trim()); return label === name || name === 'Retry' && label === 'Translate again' }); if (!node) throw new Error(`Missing App button: ${name}`); return node }
const click = async (name: string) => { await act(async () => { button(name).click() }) }
const lookup = async () => { await act(async () => { lookupButton().click() }) }
const complete = async (value = 'Context meaning') => { await act(async () => { handlers.at(-1)!.onCompleted({ text: value }) }) }
const fill = async (value: string) => { await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(source(), value); source().dispatchEvent(new Event('input', { bubbles: true })) }) }
async function select(start = 4, end = 8, event = 'selectionchange') {
    await act(async () => {
        source().focus(); source().setSelectionRange(start, end)
        if (event === 'selectionchange') document.dispatchEvent(new Event(event))
        else source().dispatchEvent(new KeyboardEvent(event, { key: 'Shift', bubbles: true }))
    })
}
const enableReadAloud = async () => { settings = { ...settings, rendering: { ...settings.rendering, readLookupAloud: true } }; await notify() }
const notify = async (handoff?: Handoff) => { await act(async () => { for (const listener of listeners) listener(handoff ? { 'workbench.window.1': { newValue: { schemaVersion: 2, pending: handoff } } } : { settings: { newValue: TEST_SETTINGS } }, handoff ? 'session' : 'local') }) }

describe('actual App explicit context selection', () => {
    it('disables context Run and Retry throughout composition even without a current candidate', async () => {
        await render(); await select(); await lookup(); await complete()
        await act(async () => { source().dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })) })
        expect(element.querySelector<HTMLButtonElement>('.run-bar > button.primary')?.disabled).toBe(true)
        expect(button('Retry').disabled).toBe(true)
        expect(lookupButton().disabled).toBe(true)
        await act(async () => { source().dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })) })
        expect(element.querySelector<HTMLButtonElement>('.run-bar > button.primary')?.disabled).toBe(false)
        expect(button('Retry').disabled).toBe(false)
        expect(requests).toHaveLength(1)
        expect(readings).toHaveLength(0)
    })

    it('ignores a null window notification without clearing a known pending transfer or local task', async () => {
        const consumed = deferred<Awaited<ReturnType<AppProps['workbench']['consume']>>>()
        props.workbench.consume = vi.fn(() => consumed.promise)
        await render()
        const incoming = { id: 'kept-pending', createdAt: 1, snapshot: { ...initial, text: 'Incoming bank task' } }
        await notify(incoming)
        await act(async () => { for (const listener of listeners) listener({ 'workbench.window.1': { newValue: null } }, 'session') })
        expect(element.querySelector('.handoff')).toBeNull()
        expect(source().value).toBe(text)
        expect(source().disabled).toBe(true)
        await act(async () => { consumed.resolve({ version: 1, type: 'workbench.session', consumed: true, payload: { schemaVersion: 2, draft: incoming.snapshot } }) })
        expect(source().value).toBe('Incoming bank task')
        expect(requests).toHaveLength(0)
        expect(readings).toHaveLength(0)
    })

    it('reads only an explicitly accepted attempt once, including same-tick checkbox intent, Retry and Ctrl+Enter', async () => {
        await render(); await select()
        await enableReadAloud(); const currentEntry = lookupEntry(); await act(async () => { currentEntry(); currentEntry() })
        expect(readings.map((reading) => reading.text)).toEqual(['bank'])
        await complete(); await click('Retry')
        expect(readings.map((reading) => reading.text)).toEqual(['bank', 'bank'])
        await complete(); await act(async () => { source().focus(); source().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true })) })
        expect(readings.map((reading) => reading.text)).toEqual(['bank', 'bank', 'bank'])
        expect(requests).toHaveLength(3)
        await click('Return to previous task'); await click('Forward')
        expect(readings).toHaveLength(3)
        expect(signals.every((signal) => signal.aborted)).toBe(true)
        expect(settings.rendering.readLookupAloud).toBe(true)
    })

    it('distinguishes manual selected, full-source and result speech and safely stops the previous voice', async () => {
        await render(); await select(); await lookup(); await complete()
        await click('Read selected expression')
        expect(button('Stop reading the expression').getAttribute('aria-pressed')).toBe('true')
        expect(button('Listen to original').getAttribute('aria-pressed')).toBe('false')
        await click('Listen to original'); await click('Listen')
        expect(readings.map((reading) => reading.text)).toEqual(['bank', text, 'Context meaning'])
        expect(signals[0]?.aborted).toBe(true); expect(signals[1]?.aborted).toBe(true)
    })

    it('keeps a usable model result when selected speech fails without leaking its private error', async () => {
        props.speech.speak = vi.fn(async () => { throw new Error('private speech failure') })
        await render(); await enableReadAloud(); await select(); await lookup(); await complete()
        expect(requests).toHaveLength(1)
        expect(element.querySelector('.translation-result')?.textContent).toBe('Context meaning')
        expect(element.textContent).not.toContain('private speech failure')
        expect(element.querySelector('.result-panel .notice[role="status"]')).not.toBeNull()
    })

    it('hides unavailable speech and resets the local preference on reopening the one saved context task', async () => {
        await render(); await enableReadAloud(); await select(); await lookup(); await complete()
        await act(async () => { await vi.advanceTimersByTimeAsync(300); root.unmount() })
        root = createRoot(element)
        await render()
        expect(settings.rendering.readLookupAloud).toBe(true)
        expect(element.querySelector('.lookup-current')?.textContent).toBe('Lookup: bank')
        expect(button('Return to previous task').disabled).toBe(true)
        expect(requests).toHaveLength(1); expect(readings).toHaveLength(1)
        props.speech = { ...props.speech, available: false }
        await render()
        expect(element.querySelector('.lookup-reading')).toBeNull()
    })

    it('rejects lookup while taking a pending transfer and receives an ordinary task without inheriting the range', async () => {
        const consumed = deferred<Awaited<ReturnType<AppProps['workbench']['consume']>>>()
        props.workbench.consume = vi.fn(() => consumed.promise)
        await render(); await select()
        const entry = lookupEntry()
        const incoming = { id: 'pending', createdAt: 1, snapshot: { ...initial, text: 'Incoming bank text', result: 'Incoming result' } }
        await notify(incoming)
        await act(async () => { entry() })
        expect(requests).toHaveLength(0); expect(readings).toHaveLength(0)
        await act(async () => { consumed.resolve({ version: 1, type: 'workbench.session', consumed: true, payload: { schemaVersion: 2, draft: incoming.snapshot } }) })
        expect(source().value).toBe('Incoming bank text')
        expect(element.querySelector('.lookup-current')).toBeNull()
    })

    it('rejects old source handlers across A to B to A and during a suspended new render before cleanup', async () => {
        await render(); await select()
        const oldProps = props, entry = lookupEntry(), gate = deferred<undefined>()
        const beforeSaves = saves.length
        props = { ...props, translation: { ...props.translation } }; suspended = gate.promise
        await act(async () => { startTransition(() => root.render(content())) })
        expect(suspendedRenders).toBeGreaterThan(0)
        await act(async () => { entry() })
        expect(requests).toHaveLength(0); expect(readings).toHaveLength(0); expect(saves).toHaveLength(beforeSaves)
        suspended = undefined; await act(async () => { gate.resolve(undefined) }); await render()
        props = oldProps; await render(); await act(async () => { entry() })
        expect(requests).toHaveLength(0)
        await select(4, 8, 'keyup'); await lookup()
        expect(requests).toHaveLength(1)
    })

    it('preserves an actual candidate and result through pure appearance changes and tab switches stay silent', async () => {
        await render(); await select()
        settings = { ...settings, appearance: { ...settings.appearance, fontSize: 'large', density: 'compact', accentColor: '#aa00ff', theme: 'dark' } }
        await notify()
        expect(lookupButton().disabled).toBe(false)
        expect(element.querySelector('.translation-result')?.textContent).toBe('Ordinary parent')
        await click('History'); await click('Translate workspace')
        expect(requests).toHaveLength(0); expect(readings).toHaveLength(0)
    })

    it.each(['blur', 'outside-button', 'blank', 'submit-leave', 'window-blur', 'hidden'])('clears only the temporary candidate after %s and rejects late events', async (action) => {
        await render(); await select(); await lookup(); await complete('Retained meaning')
        await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
        await select(text.lastIndexOf('bank'), text.lastIndexOf('bank') + 4)
        const entry = lookupEntry(), beforeSaves = saves.length
        await act(async () => {
            if (action === 'blur') source().blur()
            else if (action === 'outside-button') button('Copy').focus()
            else if (action === 'blank') element.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
            else if (action === 'submit-leave') { lookupButton().focus(); button('Copy').focus() }
            else if (action === 'window-blur') window.dispatchEvent(new Event('blur'))
            else { vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden'); document.dispatchEvent(new Event('visibilitychange')) }
        })
        expect(element.querySelector('.lookup-candidate')).toBeNull()
        expect(lookupButton().disabled).toBe(true)
        await act(async () => {
            entry()
            source().dispatchEvent(new Event('select', { bubbles: true }))
            source().dispatchEvent(new KeyboardEvent('keyup', { key: 'Tab', bubbles: true }))
            source().dispatchEvent(new MouseEvent('pointerup', { bubbles: true }))
            await vi.advanceTimersByTimeAsync(1000)
        })
        expect(requests).toHaveLength(1); expect(readings).toHaveLength(0); expect(saves).toHaveLength(beforeSaves)
        expect(source().value).toBe(text)
        expect(element.querySelector('.lookup-current')?.textContent).toBe('Lookup: bank')
        expect(element.querySelector('.translation-result')?.textContent).toBe('Retained meaning')
        if (action === 'hidden') vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
        await act(async () => { source().focus(); document.dispatchEvent(new Event('selectionchange')); source().dispatchEvent(new KeyboardEvent('keyup', { key: 'Tab', bubbles: true })) })
        expect(lookupButton().disabled).toBe(true)
        await select(); await lookup(); expect(requests).toHaveLength(2)
    })

    it('starts only once under StrictMode and rejects an unconfigured current Provider', async () => {
        await render(true); await select(); await lookup()
        expect(requests).toHaveLength(1)
        await complete(); settings = { ...settings, providers: [] }; delete settings.defaultProviderId
        await notify(); await select(); await lookup()
        expect(requests).toHaveLength(1); expect(readings).toHaveLength(0)
    })
    it('opens a selected word on its own, without the sentence, and Back returns to the parent without a request', async () => {
        await render(); await select(); const open = button('Translate selected text')
        expect(open.textContent).toBe('Translate'); expect(open.title).toBe(''); expect(lookupButton().title).toBe('Look up in the context of the sentence')
        await act(async () => { open.click(); open.click() })
        expect(requests).toHaveLength(1)
        expect(requests[0]).toEqual({ text: 'bank', sourceLanguage: 'en', targetLanguage: 'zh-Hans', providerId: 'p1', modelId: 'gpt-4o-mini', actionId: 'translate', wordLookup: 'details' })
        expect(source().value).toBe('bank'); expect(document.activeElement?.tagName).toBe('H2')
        await complete('Word: bank'); await click('Back')
        expect(source().value).toBe(text); expect(element.querySelector('.translation-result')?.textContent).toBe('Ordinary parent')
        await click('Forward'); expect(source().value).toBe('bank'); expect(requests).toHaveLength(1)
    })
    it('names the language of the sentence for the word, but not after the text was edited', async () => {
        data.draft = { ...structuredClone(initial), sourceLanguage: 'auto', language: { sourceLanguage: 'fr', targetLanguage: 'zh-Hans', sourceKind: 'detected' } }
        await render(); await select(); await click('Translate selected text')
        expect(requests[0]).toMatchObject({ text: 'bank', sourceLanguage: 'auto', lookupSourceLanguage: 'fr', wordLookup: 'details' })
        await complete('Word: bank'); await click('Back')
        await fill('The other bank is closed.'); await select(10, 14); await click('Translate selected text')
        expect(requests[1]).toMatchObject({ text: 'bank', wordLookup: 'details' }); expect(requests[1]).not.toHaveProperty('lookupSourceLanguage')
    })
    it('translates a selected phrase on its own as ordinary text and Back returns to the parent without a request', async () => {
        await render(); await select(4, 14); const open = button('Translate selected text'); expect(open.disabled).toBe(false)
        await act(async () => { open.click(); open.click() })
        expect(requests).toEqual([{ text: text.slice(4, 14), sourceLanguage: 'en', targetLanguage: 'zh-Hans', providerId: 'p1', modelId: 'gpt-4o-mini', actionId: 'translate' }])
        expect(source().value).toBe(text.slice(4, 14)); expect(document.activeElement?.tagName).toBe('H2')
        await complete('Phrase'); await click('Back'); expect(source().value).toBe(text); expect(requests).toHaveLength(1)
    })

    it('uses Translate from a Polish parent, retries the same range and distinguishes another occurrence', async () => {
        data.draft = { ...initial, actionId: 'polish' }
        await render(); await select(); await lookup(); await complete('First meaning')
        expect(requests[0]?.actionId).toBe('translate')
        await select(); await lookup(); await complete('First meaning retried')
        await click('Return to previous task')
        expect(element.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="Action"]')?.value).toBe('polish')
        await click('Forward')
        await select(text.lastIndexOf('bank'), text.lastIndexOf('bank') + 4); await lookup(); await complete('River meaning')
        await click('Return to previous task')
        expect(element.querySelector('.translation-result')?.textContent).toBe('First meaning retried')
        expect(requests).toHaveLength(3)
    })

    it('rejects an undrawn DOM value and a retained handler after an input edit', async () => {
        await render(); await select()
        const entry = lookupEntry()
        await act(async () => { source().value = 'Changed bank input'; entry() })
        expect(requests).toHaveLength(0)
        await fill('New bank input'); await act(async () => { entry() })
        expect(requests).toHaveLength(0); expect(lookupButton().disabled).toBe(true)
    })

    it('does not submit candidates with Ctrl+Enter and ignores real composition events', async () => {
        await render(); await select()
        await act(async () => { source().dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })) })
        await select(); await act(async () => { source().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, isComposing: true, bubbles: true })); lookupEntry()() })
        expect(requests).toHaveLength(0)
        await act(async () => { source().dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })) })
        expect(lookupButton().disabled).toBe(true)
        await select(); await act(async () => { source().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true })) })
        expect(requests).toHaveLength(1)
        expect(requests[0]?.contextualLookup).toBeUndefined()
        expect(readings).toHaveLength(0)
    })

    it.each([100, 101])('accepts only the term limit without truncating a %i character selection', async (length) => {
        await render(); await fill(`X ${'b'.repeat(length)} Y`); await select(2, length + 2); await lookup()
        expect(requests).toHaveLength(length === 100 ? 1 : 0)
        if (length === 100) expect(requests[0]?.contextualLookup).toEqual({ start: 2, end: 102 })
    })

    it.each(['Exit context lookup', 'Clear input'])('%s removes the mode, focuses text and keeps stopped context for Back', async (operation) => {
        await render(); await select(); await lookup()
        await act(async () => { handlers[0]!.onDelta('Latest fragment') })
        await click(operation)
        expect(element.querySelector('.lookup-current')).toBeNull()
        expect(document.activeElement).toBe(source())
        await click('Back')
        expect(element.querySelector('.translation-result')?.textContent).toBe('Latest fragment')
        expect(element.querySelector('.lookup-current')?.textContent).toBe('Lookup: bank')
        expect(requests).toHaveLength(1); expect(cancel).toHaveBeenCalledTimes(1)
        await act(async () => { handlers[0]!.onCompleted({ text: 'Late old result' }) })
        expect(element.querySelector('.translation-result')?.textContent).toBe('Latest fragment')
    })

    it('collects the result occurrence only through configuration fallback', async () => {
        const collected = vi.spyOn(props.vocabulary, 'collect')
        await render(); await select(); await lookup(); await complete('Saved context meaning')
        settings = { ...settings, providers: [{ ...settings.providers[0]!, id: 'replacement' }], defaultProviderId: 'replacement' }
        await notify(); await click('Save word')
        expect(collected).toHaveBeenCalledWith({ term: 'bank', description: 'Saved context meaning', sourceLanguage: 'en', targetLanguage: 'zh-Hans' })
        expect(element.querySelector('.lookup-result-source')?.textContent).toBe('Lookup: bank')
        expect(requests).toHaveLength(1)
    })

    it('opens contextual History with a clear star label and restores ordinary History without a request', async () => {
        const contextual = historyItemV1Schema.parse({ ...initial, schemaVersion: 1, id: 'context', dedupeKey: 'a'.repeat(64), createdAt: 1, updatedAt: 2, favorite: true, actionName: 'Translate', providerName: 'Provider', surface: 'workbench', contextualLookup: { start: 4, end: 8 } })
        const ordinary = { ...contextual, id: 'ordinary', contextualLookup: undefined }
        props.history.list = async () => ({ items: [contextual, ordinary], truncated: false })
        props.history.stats = async () => ({ count: 2, favoriteCount: 2 })
        await render(); await enableReadAloud(); await click('History')
        await act(async () => { element.querySelector<HTMLButtonElement>('[data-history-id="context"] .record-disclosure')!.click() })
        expect(element.querySelector('.history-context-lookup')?.textContent).toBe('Lookup: bank')
        expect(element.querySelector('.history-star')?.getAttribute('aria-label')).toContain('Lookup: bank')
        await act(async () => { element.querySelector<HTMLButtonElement>('[data-history-id="context"] .record-open')!.click() })
        expect(element.querySelector('.lookup-current')?.textContent).toBe('Lookup: bank')
        await click('History')
        await act(async () => { element.querySelector<HTMLButtonElement>('[data-history-id="ordinary"] .record-disclosure')!.click() })
        await act(async () => { element.querySelector<HTMLButtonElement>('[data-history-id="ordinary"] .record-open')!.click() })
        expect(element.querySelector('.lookup-current')).toBeNull()
        expect(requests).toHaveLength(0); expect(readings).toHaveLength(0)
    })
    it('selects with onSelect, keeps blur to the submit button and starts once with the full original', async () => {
        await render(); await act(async () => { await vi.advanceTimersByTimeAsync(300) })
        const priorSaves = saves.length
        await select(3, 9)
        expect(lookupButton().disabled).toBe(false)
        expect(element.querySelector('.lookup-candidate')?.textContent).toBe('bank')
        await act(async () => { lookupButton().focus(); await vi.advanceTimersByTimeAsync(300) })
        expect(saves).toHaveLength(priorSaves); expect(requests).toHaveLength(0); expect(readings).toHaveLength(0)
        await act(async () => { const entry = lookupEntry(); entry(); entry() })
        expect(requests).toEqual([{ text, sourceLanguage: 'en', targetLanguage: 'zh-Hans', providerId: 'p1', modelId: 'gpt-4o-mini', actionId: 'translate', contextualLookup: { start: 4, end: 8 } }])
        expect(source().value).toBe(text); expect(source().disabled).toBe(true)
        expect(document.activeElement).toBe(element.querySelector('.contextual-lookup'))
        await complete()
        expect(element.querySelector('.comparison-original')).toBeNull()
        expect(element.querySelector('.comparison-original')).toBeNull()
        expect(element.querySelector('script')).toBeNull()
        await click('Return to previous task')
        expect(element.querySelector('.translation-result')?.textContent).toBe('Ordinary parent')
        await click('Forward')
        expect(element.querySelector('.translation-result')?.textContent).toBe('Context meaning')
        expect(requests).toHaveLength(1); expect(readings).toHaveLength(0)
    })

    it.each([[0, text.length], [text.indexOf('<'), text.indexOf('<') + 1], [text.indexOf('\n') - 1, text.indexOf('\n') + 2], [4, 4]])('rejects invalid selection %i–%i without a request or sound', async (start, end) => {
        await render(); await select(start, end); await lookup()
        expect(lookupButton().disabled).toBe(true); expect(requests).toHaveLength(0); expect(readings).toHaveLength(0)
    })

    it('supports Shift selection and ignores a DOM range changed after the last candidate', async () => {
        await render(); await select(4, 8, 'keyup')
        expect(lookupButton().disabled).toBe(false)
        await act(async () => { source().setSelectionRange(text.lastIndexOf('bank'), text.lastIndexOf('bank') + 4); lookupEntry()() })
        expect(requests).toHaveLength(0)
        expect(lookupButton().disabled).toBe(true)
        await select(text.lastIndexOf('bank'), text.lastIndexOf('bank') + 4); await lookup()
        expect(requests[0]?.contextualLookup?.start).toBe(text.lastIndexOf('bank'))
    })
})

describe('Panel captured automatic submission through the real App and session', () => {
    const enable = async (lookupAutomatically = true) => { settings = { ...settings, rendering: { ...settings.rendering, lookupAutomatically } }; await notify() }
    it('rejects an old configuration callback and an explicitly disabled mode without a request', async () => {
        await render(); await enable(); await select()
        const captured = captureDisplayLookup(source(), lookupUiOptions.at(-1)!)!
        expect(captured.current()).toBe(true); settings = { ...settings, revision: settings.revision + 1 }; await notify()
        expect(captured.current()).toBe(false); expect(captured.submit()).toBe(false); expect(requests).toHaveLength(0)
        await select(); const next = captureDisplayLookup(source(), lookupUiOptions.at(-1)!)!
        await enable(false); expect(next.current()).toBe(false); expect(next.submit()).toBe(false); expect(requests).toHaveLength(0)
    })
    it('starts the existing session once, retires the captured callback and rejects same current range automatic Retry', async () => {
        await render(); await enable(); await select()
        const captured = captureDisplayLookup(source(), lookupUiOptions.at(-1)!)!
        await act(async () => { expect(captured.submit()).toBe(true); expect(captured.submit()).toBe(false) })
        expect(requests).toHaveLength(1); expect(requests[0]?.text).toBe(text); expect(requests[0]?.contextualLookup).toEqual({ start: 4, end: 8 })
        await complete(); await select(); expect(captureDisplayLookup(source(), lookupUiOptions.at(-1)!)).toBeUndefined()
        expect(requests).toHaveLength(1); expect(readings).toHaveLength(0)
    })
})
