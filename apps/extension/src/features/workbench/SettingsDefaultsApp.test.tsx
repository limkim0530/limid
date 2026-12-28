import { projectWorkbenchSettings, type Handoff, type WorkbenchRequest, type WorkbenchSettings, type WorkbenchSnapshot } from '@limid/contracts'
import { act, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App, type AppProps } from '../../../entrypoints/sidepanel/App'
import { failOpenSitePolicy } from '../../platform/chrome/runtime/runtime-request-client'
import type { TranslationStreamHandlers } from '../../platform/chrome/runtime/translation-port-client'
import { createWorkbenchClient } from '../../platform/chrome/runtime/workbench-client'
import { TEST_SETTINGS } from '../../test-utils/fakes'
import { preparePageSelectDom } from '../../test-utils/page-controls'

const initial: WorkbenchSnapshot = { text: 'Original <literal>\nsecond line', sourceLanguage: 'en', targetLanguage: 'zh-Hans',
    providerId: 'p1', modelId: 'gpt-4o-mini', actionId: 'polish', result: 'Old readable result', status: 'completed',
    outputRenderingFormat: 'text', language: { sourceLanguage: 'en', targetLanguage: 'zh-Hans', sourceKind: 'explicit' } }
type StorageListener = (changes: Record<string, chrome.storage.StorageChange>, area: string) => void
function deferred<T>() {
    let resolve!: (value: T) => void, reject!: (reason: unknown) => void
    const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
    return { promise, resolve, reject }
}
let root: Root, element: HTMLDivElement, props: AppProps, config: WorkbenchSettings
let listeners: Set<StorageListener>, requests: WorkbenchRequest[], saved: WorkbenchSnapshot[], handlers: TranslationStreamHandlers[]
let reads: ReturnType<typeof deferred<WorkbenchSettings>>[]
let consumeGate: Promise<unknown> | undefined, sessionFailure: boolean, draft: WorkbenchSnapshot
const clipboard = vi.fn(), cancel = vi.fn(), collect = vi.fn(), review = vi.fn(), setFavorite = vi.fn(), speak = vi.fn(async () => undefined)
const settingsCount = () => requests.filter(request => request.type === 'workbench.settings.get').length
const client = () => createWorkbenchClient(async request => {
    requests.push(structuredClone(request))
    if (request.type === 'workbench.settings.get') return { version: 1, type: 'workbench.settings', payload: reads.length ? await reads.shift()!.promise : structuredClone(config) }
    if (request.type === 'workbench.session.save') { saved.push(request.payload); return { version: 1, type: 'workbench.session', payload: { schemaVersion: 2, draft: request.payload } } }
    if (request.type === 'workbench.handoff.consume') {
        if (consumeGate) return await consumeGate
        return { version: 1, type: 'workbench.session', consumed: true, payload: { schemaVersion: 2, draft: { ...initial, text: 'Incoming task', result: 'Incoming result' } } }
    }
    if (sessionFailure) throw new Error('Session truth unavailable')
    return { version: 1, type: 'workbench.session', payload: { schemaVersion: 2, draft } }
})

beforeEach(() => {
    preparePageSelectDom()
    vi.useFakeTimers()
    vi.clearAllMocks()
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    listeners = new Set(); requests = []; saved = []; handlers = []; reads = []; consumeGate = undefined; sessionFailure = false; draft = structuredClone(initial)
    config = projectWorkbenchSettings(structuredClone(TEST_SETTINGS))
    config.translation = { sourceLanguage: 'auto', targetLanguage: 'auto', autoTargets: { first: 'ja', second: 'en' } }
    config.providers[0]!.models.push({ id: 'new-model' })
    config.providers[0]!.defaultModelId = 'new-model'
    config.appearance = { ...config.appearance, theme: 'light', language: 'en' }
    config.rendering = { markdown: false, wordHover: false, lookupAutomatically: false, readLookupAloud: false }
    vi.stubGlobal('chrome', { windows: { getCurrent: async () => ({ id: 1 }) }, storage: { onChanged: {
        addListener: (listener: StorageListener) => listeners.add(listener), removeListener: (listener: StorageListener) => listeners.delete(listener),
    } } })
    vi.stubGlobal('navigator', { clipboard: { writeText: clipboard.mockResolvedValue(undefined) } })
    props = {
        workbench: client(), uiLanguage: 'en',
        runtime: { getSettingsProjection: vi.fn(), getSitePolicy: async () => failOpenSitePolicy(), openOptions: vi.fn(), startRegionCapture: vi.fn(), setCardPosition: vi.fn() },
        translation: { start: (_input, callbacks) => { handlers.push(callbacks); return { requestId: String(handlers.length), cancel } }, dispose: vi.fn() },
        history: { list: async () => ({ items: [], truncated: false }), stats: async () => ({ count: 0, favoriteCount: 0 }), count: async () => 0, setFavorite, remove: vi.fn(), clear: vi.fn(), subscribe: () => () => undefined },
        vocabulary: { lookup: async () => undefined, collect, sample: async () => [], generationWords: async () => [], review, forget: vi.fn(), list: async () => ({ items: [], truncated: false }), count: async () => 0, clear: vi.fn(), subscribe: () => () => undefined },
        speech: { available: true, voices: async () => [], cancel: vi.fn(), speak },
    }
    element = document.createElement('div'); document.body.append(element); root = createRoot(element)
})
afterEach(async () => {
    await act(async () => root.unmount())
    element.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers()
})
const render = async (strict = false) => { await act(async () => root.render(strict ? <StrictMode><App {...props} /></StrictMode> : <App {...props} />)) }
const source = () => element.querySelector('textarea')!
const result = () => element.querySelector('.translation-result')?.textContent
const status = () => element.querySelector('.task-defaults-line [role="status"]')?.textContent
const inline = () => element.querySelector<HTMLButtonElement>('.task-defaults-line button')!
const toggle = () => element.querySelector<HTMLButtonElement>('.task-options-trigger')!
function button(label: string): HTMLButtonElement {
    const found = [...element.querySelectorAll('button')].find(node => (node.getAttribute('aria-label') ?? node.textContent?.trim()) === label)
    if (!found) throw new Error('Missing button: ' + label)
    return found
}
const click = async (label: string) => { await act(async () => button(label).click()) }
const fill = async (text: string) => { await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(source(), text)
    source().dispatchEvent(new Event('input', { bubbles: true }))
}) }
const notify = async () => { await act(async () => { for (const listener of listeners) listener({ settings: { newValue: config } }, 'local') }) }
function retainedClick(node: HTMLButtonElement): () => void {
    const key = Object.keys(node).find(key => key.startsWith('__reactProps'))!
    const callback = (node as unknown as Record<string, { onClick: (event: { currentTarget: HTMLButtonElement }) => void }>)[key]!.onClick
    return () => callback({ currentTarget: node })
}
const hold = () => { const gate = deferred<WorkbenchSettings>(); reads.push(gate); return gate }
const selection = () => ['From', 'To', 'Provider', 'Model', 'Action'].map(label => element.querySelector(`[aria-label="${label}"]`)?.getAttribute('data-value'))
const expectNoSideEffects = () => {
    expect(handlers).toHaveLength(0)
    expect(collect).not.toHaveBeenCalled()
    expect(review).not.toHaveBeenCalled()
    expect(setFavorite).not.toHaveBeenCalled()
}

describe('mounted settings defaults', () => {
    it('reads and applies once, preserves old tools and action, saves the draft, and restores both tasks without requests', async () => {
        await render()
        expect(status()).toBe('Current task differs from settings')
        const before = settingsCount()
        await act(async () => { inline().focus(); inline().click() })
        expect(settingsCount()).toBe(before + 1)
        expect(selection()).toEqual(['auto', 'auto', 'p1', 'new-model', 'polish'])
        expect(source().value).toBe(initial.text)
        expect(result()).toBe(initial.result)
        expect(status()).toBeUndefined(); expect(element.querySelector('.task-defaults-line')).toBeNull()
        expect(document.activeElement).toBe(toggle())
        expect(element.textContent).toContain('Showing the previous result.')
        await click('Copy')
        expect(clipboard).toHaveBeenCalledWith(initial.result)
        await click('Listen')
        expect(speak).toHaveBeenCalledWith(expect.objectContaining({ text: initial.result, language: 'zh-Hans' }), expect.anything())
        await act(async () => vi.advanceTimersByTimeAsync(250))
        expect(saved.at(-1)).toEqual({ text: initial.text, actionId: 'polish', sourceLanguage: 'auto', targetLanguage: 'auto', autoTargets: { first: 'ja', second: 'en' }, providerId: 'p1', modelId: 'new-model', result: '', outputRenderingFormat: 'inherit', status: 'idle' })
        await click('Back')
        expect(selection()).toEqual(['en', 'zh-Hans', 'p1', 'gpt-4o-mini', 'polish'])
        expect(result()).toBe(initial.result)
        expect(button('Back').disabled).toBe(true)
        await click('Forward')
        expect(selection()).toEqual(['auto', 'auto', 'p1', 'new-model', 'polish'])
        expect(result()).toBe(initial.result)
        expectNoSideEffects()
        await click('Run action')
        expect(handlers).toHaveLength(1)
        expect(element.querySelector('main')?.dataset.status).toBe('connecting')
        expect(status()).toBeUndefined()
    })

    it('claims repeated inline application once and omits duplicate controls from task options', async () => {
        await render()
        await act(async () => toggle().click())
        expect(element.querySelector('.task-defaults-option')).toBeNull()
        const gate = hold(), readCount = settingsCount(), apply = inline(), invoke = retainedClick(apply)
        await act(async () => { apply.focus(); apply.click(); invoke(); invoke() })
        expect(settingsCount()).toBe(readCount + 1)
        expect(apply.disabled).toBe(true)
        expect(inline().disabled).toBe(true)
        expect(apply.getAttribute('aria-busy')).toBe('true')
        await act(async () => gate.resolve(config))
        expect(inline()).toBeNull()
        expect(element.querySelector('.task-defaults-option')).toBeNull()
        expect(document.activeElement).toBe(toggle())
        await act(async () => invoke())
        expect(settingsCount()).toBe(readCount + 1)
        expect(button('Back').disabled).toBe(false)
        expectNoSideEffects()
    })

    for (const outcome of ['success', 'failure'] as const) for (const oldFirst of [true, false]) {
        it(`lets the newer notification complete the same intent; old ${outcome}, oldFirst=${oldFirst}`, async () => {
            await render(true)
            const old = hold(), oldConfig = structuredClone(config), before = settingsCount()
            await act(async () => inline().click())
            const newest = hold()
            config.translation = { sourceLanguage: 'fr', targetLanguage: 'de', autoTargets: { first: 'ja', second: 'en' } }
            config.revision += 1
            await notify()
            const releaseOld = async () => { await act(async () => { if (outcome === 'success') old.resolve(oldConfig); else old.reject(new Error('Old read failure')) }) }
            if (oldFirst) {
                await releaseOld()
                expect(status()).toBe('Reading latest settings…')
                expect(inline().disabled).toBe(true)
                expect(selection()).toEqual(['en', 'zh-Hans', 'p1', 'gpt-4o-mini', 'polish'])
            }
            await act(async () => newest.resolve(config))
            if (!oldFirst) await releaseOld()
            expect(settingsCount()).toBe(before + 2)
            expect(selection()).toEqual(['fr', 'de', 'p1', 'new-model', 'polish'])
            expect(status()).toBeUndefined(); expect(element.querySelector('.task-defaults-line')).toBeNull()
            expect(element.querySelector('[role="alert"]')).toBeNull()
            expect(result()).toBe(initial.result)
            expectNoSideEffects()
        })
    }

    it('keeps the newest failure after old success and retries exactly one fresh read without translating', async () => {
        await render()
        const old = hold(), oldConfig = structuredClone(config), before = settingsCount(), originalSelection = selection()
        await act(async () => { inline().focus(); inline().click() })
        const newest = hold()
        config.revision += 1
        await notify()
        await act(async () => newest.reject(new Error('Current read failure')))
        expect(selection()).toEqual(originalSelection)
        expect(result()).toBe(initial.result)
        expect(inline().textContent).toBe('Retry applying')
        expect(document.activeElement).toBe(inline())
        expect(element.querySelectorAll('[role="alert"]')).toHaveLength(1)
        await act(async () => old.resolve(oldConfig))
        expect(inline().textContent).toBe('Retry applying')
        await act(async () => inline().click())
        expect(settingsCount()).toBe(before + 3)
        expect(selection()).toEqual(['auto', 'auto', 'p1', 'new-model', 'polish'])
        expect(status()).toBeUndefined(); expect(element.querySelector('.task-defaults-line')).toBeNull()
        expectNoSideEffects()
    })

    it('adopts a latest matching configuration without a task branch, and unrelated notifications keep success silent', async () => {
        await render()
        const gate = hold()
        await act(async () => inline().click())
        config.translation = { ...config.translation, sourceLanguage: 'en', targetLanguage: 'zh-Hans' }
        config.providers[0]!.defaultModelId = 'gpt-4o-mini'
        await act(async () => gate.resolve(config))
        expect(status()).toBe('This task already uses the settings defaults.')
        expect(button('Back').disabled).toBe(true)
        expect(result()).toBe(initial.result)
        config.appearance = { ...config.appearance, theme: 'dark', fontSize: 'large' }
        config.speech.rate = 1.2
        config.rendering.markdown = true
        config.revision += 1
        await notify()
        expect(inline()).toBeNull()
        expect(document.documentElement.dataset.theme).toBe('dark')
        expect(selection()).toEqual(['en', 'zh-Hans', 'p1', 'gpt-4o-mini', 'polish'])
        expectNoSideEffects()
    })

    it.each(['edit', 'clear', 'run', 'back', 'view', 'handoff', 'pagehide', 'workbench', 'translation', 'unmount'] as const)('retires application and focus after %s while a legal read can still update settings', async kind => {
        await render(true)
        if (kind === 'back') await fill('New draft before application')
        const gate = hold(), invoke = retainedClick(inline())
        await act(async () => { inline().focus(); inline().click() })
        if (kind === 'edit') await fill('Edited while reading')
        if (kind === 'clear') await click('Clear input')
        if (kind === 'run') await click('Run action')
        if (kind === 'back') await click('Back')
        if (kind === 'view') await click('History')
        if (kind === 'handoff') {
            const pending: Handoff = { id: 'incoming', createdAt: 1, snapshot: { ...initial, text: 'Incoming task', result: 'Incoming result' } }
            await act(async () => { for (const listener of listeners) listener({ 'workbench.window.1': { newValue: { schemaVersion: 2, pending } } }, 'session') })
        }
        if (kind === 'pagehide') await act(async () => window.dispatchEvent(new Event('pagehide')))
        if (kind === 'workbench') { props.workbench = client(); await render(true) }
        if (kind === 'translation') { props.translation = { ...props.translation, start: vi.fn(() => ({ requestId: 'new-client', cancel })) }; await render(true) }
        if (kind === 'unmount') await act(async () => root.render(<></>))
        const before = element.querySelector('textarea')?.value, beforeSelection = selection(), focus = document.activeElement
        await act(async () => gate.resolve(config))
        expect(element.querySelector('textarea')?.value).toBe(before)
        expect(selection()).toEqual(beforeSelection)
        expect(element.textContent).not.toContain('Applied defaults from settings.')
        expect(document.activeElement).toBe(focus)
        if (kind !== 'pagehide' && kind !== 'view') {
            const count = settingsCount()
            await act(async () => invoke())
            expect(settingsCount()).toBe(count)
        }
        if (kind === 'run') { expect(handlers).toHaveLength(1); expect(cancel).not.toHaveBeenCalled() }
        else expect(handlers).toHaveLength(0)
    })

    it('keeps the user’s moved focus and clears success on a new relevant difference', async () => {
        await render()
        const gate = hold()
        await act(async () => { inline().focus(); inline().click(); source().focus() })
        await act(async () => gate.resolve(config))
        expect(document.activeElement).toBe(source())
        expect(status()).toBeUndefined(); expect(element.querySelector('.task-defaults-line')).toBeNull()
        config.translation.targetLanguage = 'fr'
        await notify()
        expect(status()).toBe('Current task differs from settings')
        expect(source().value).toBe(initial.text)
    })

    it('uses synchronous IME and running gates before starting another read', async () => {
        await render()
        const invoke = retainedClick(inline()), before = settingsCount()
        await act(async () => { source().dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })); invoke() })
        expect(settingsCount()).toBe(before)
        await act(async () => source().dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })))
        await act(async () => { button('Run action').click(); invoke() })
        expect(settingsCount()).toBe(before)
    })

    it('rejects application while receiving and while session truth is unknown', async () => {
        await render()
        const invoke = retainedClick(inline()), before = settingsCount(), gate = deferred<unknown>()
        consumeGate = gate.promise
        const pending: Handoff = { id: 'uncertain', createdAt: 1, snapshot: initial }
        await act(async () => { for (const listener of listeners) listener({ 'workbench.window.1': { newValue: { schemaVersion: 2, pending } } }, 'session') })
        await act(async () => invoke())
        expect(settingsCount()).toBe(before)
        sessionFailure = true
        await act(async () => gate.reject(new Error('Lost consume reply')))
        await act(async () => invoke())
        expect(settingsCount()).toBe(before)
        expect(source().value).toBe(initial.text)
        expect(result()).toBe(initial.result)
    })

    it.each(['cancelled', 'failed'] as const)('keeps a %s fragment and runs the applied draft only on an explicit Retry', async terminal => {
        draft = { ...initial, status: terminal, result: 'Readable partial result' }
        await render()
        await act(async () => inline().click())
        expect(result()).toBe(draft.result)
        expect(element.textContent).toContain('Showing the previous result.')
        await act(async () => vi.advanceTimersByTimeAsync(250))
        expect(saved.at(-1)).toMatchObject({ modelId: 'new-model', targetLanguage: 'auto', result: '', status: 'idle' })
        expectNoSideEffects()
        await click('Retry')
        expect(handlers).toHaveLength(1)
        expect(element.querySelector('main')?.dataset.status).toBe('connecting')
        await act(async () => handlers[0]!.onCompleted({ text: 'New explicit result' }))
        expect(result()).toBe('New explicit result')
        expect(element.textContent).not.toContain('Showing the previous result.')
    })

    it('keeps word details wholly intact without a default model, then applies valid defaults while retaining detail identity', async () => {
        draft = { ...initial, text: 'bank', actionId: 'translate', wordLookup: 'details', lookupSourceLanguage: 'en' }
        const configured = structuredClone(config)
        config.providers = []
        delete config.defaultProviderId
        await render()
        await act(async () => inline().click())
        expect(selection()).toEqual(['en', 'zh-Hans', 'p1', 'gpt-4o-mini', 'translate'])
        expect(status()).toContain('Configure a provider and model')
        expect(result()).toBe(initial.result)
        expect(button('Back').disabled).toBe(true)
        await act(async () => vi.advanceTimersByTimeAsync(250))
        expect(saved.at(-1)).toMatchObject({ wordLookup: 'details', lookupSourceLanguage: 'en', modelId: 'gpt-4o-mini', status: 'completed' })
        config = configured
        await notify()
        await act(async () => inline().click())
        expect(selection()).toEqual(['auto', 'auto', 'p1', 'new-model', 'translate'])
        await act(async () => vi.advanceTimersByTimeAsync(250))
        expect(saved.at(-1)).toMatchObject({ text: 'bank', wordLookup: 'details', lookupSourceLanguage: 'en', modelId: 'new-model', status: 'idle', result: '' })
        expectNoSideEffects()
    })

    it('applies languages to an ordinary empty-provider task and does not keep unavailable provider/model choices', async () => {
        config.providers = []
        delete config.defaultProviderId
        await render()
        await act(async () => inline().click())
        expect(selection()).toEqual(['auto', 'auto', '', '', 'polish'])
        expect(result()).toBe(initial.result)
        await act(async () => vi.advanceTimersByTimeAsync(250))
        expect(saved.at(-1)?.providerId).toBeUndefined()
        expect(saved.at(-1)?.modelId).toBeUndefined()
        expect(saved.at(-1)?.targetLanguage).toBe('auto')
        expectNoSideEffects()
    })

    it('allows a failed settings read to retry even when the last projection already matches', async () => {
        config.translation = { ...config.translation, sourceLanguage: 'en', targetLanguage: 'zh-Hans' }
        config.providers[0]!.defaultModelId = 'gpt-4o-mini'
        await render()
        const gate = hold(), before = settingsCount()
        await notify()
        await act(async () => gate.reject(new Error('Current notification failed')))
        expect(inline().textContent).toBe('Retry applying')
        expect(inline().disabled).toBe(false)
        await act(async () => inline().click())
        expect(settingsCount()).toBe(before + 2)
        expect(status()).toBe('This task already uses the settings defaults.')
        expect(element.querySelector('[role="alert"]')).toBeNull()
        expect(button('Back').disabled).toBe(true)
        expectNoSideEffects()
    })

    it('retires the panel on true pagehide so late settings cannot reconcile its task or accept a newly rendered handler', async () => {
        await render()
        const gate = hold(), before = settingsCount(), originalSelection = selection()
        await act(async () => inline().click())
        await act(async () => window.dispatchEvent(new Event('pagehide')))
        config.providers = [{ id: 'replacement', name: 'Replacement', defaultModelId: 'replacement-model', models: [{ id: 'replacement-model' }] }]
        config.defaultProviderId = 'replacement'
        await act(async () => gate.resolve(config))
        expect(selection()).toEqual(originalSelection)
        expect(result()).toBe(initial.result)
        await act(async () => retainedClick(inline())())
        expect(settingsCount()).toBe(before + 1)
        expect(element.textContent).not.toContain('Applied defaults from settings.')
    })
})
