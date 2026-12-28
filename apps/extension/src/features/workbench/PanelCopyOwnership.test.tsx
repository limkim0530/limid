import { choosePageControl } from '../../test-utils/page-controls'
import { projectWorkbenchSettings, settingsSchema, workbenchSessionSchema, type Handoff, type WorkbenchRequest, type WorkbenchSession, type WorkbenchSnapshot } from '@limid/contracts'
import { act, startTransition, StrictMode, Suspense, use, useLayoutEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App, type AppProps } from '../../../entrypoints/sidepanel/App'
import { failOpenSitePolicy } from '../../platform/chrome/runtime/runtime-request-client'
import type { TranslationStreamHandlers } from '../../platform/chrome/runtime/translation-port-client'
import { createWorkbenchClient } from '../../platform/chrome/runtime/workbench-client'
import { TEST_SETTINGS } from '../../test-utils/fakes'
import { lexMarkdown } from '../markdown/lex-markdown'

const raw = '**First** result.\n第二行\u0000尾'
const unavailable = 'Copy was unavailable. Select the result to copy it manually.'
const draftNotSaved = 'This draft could not be saved'
const initial: WorkbenchSnapshot = { outputRenderingFormat: 'inherit' as const, text: 'Original sentence.', sourceLanguage: 'en', targetLanguage: 'zh-Hans', providerId: 'p1', modelId: 'gpt-4o-mini', actionId: 'translate', result: raw, status: 'completed', resultTruncated: false }
const incoming: Handoff = { id: 'copy-handoff', createdAt: 1, snapshot: { ...initial, text: 'Another original.', result: 'Another result.' } }
type StorageListener = (changes: Record<string, chrome.storage.StorageChange>, area: string) => void
function deferred<T>() {
    let resolve!: (value: T) => void
    let reject!: (reason: unknown) => void
    const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
    return { promise, resolve, reject }
}

let root: Root | undefined
let element: HTMLDivElement
let props: AppProps
let listeners: Set<StorageListener>
let handlers: TranslationStreamHandlers[]
let requests: WorkbenchRequest[]
let copies: { text: string; pending: ReturnType<typeof deferred<undefined>> }[]
let settings: ReturnType<typeof projectWorkbenchSettings>
let data: WorkbenchSession
let saveFailure: boolean
let settingsFailure: Error | undefined
let consumption: ReturnType<typeof deferred<unknown>> | undefined
let strict: boolean
let suspended: Promise<undefined> | undefined
let suspendedRenders: number
let layoutDelivery: (() => void) | undefined
const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
const write = vi.fn<(text: string) => Promise<void>>()
const saved = vi.fn()
const translationStart = vi.fn<AppProps['translation']['start']>()
const startRegionCapture = vi.fn<AppProps['runtime']['startRegionCapture']>()
const collectWord = vi.fn<AppProps['vocabulary']['collect']>()
const setFavorite = vi.fn<AppProps['history']['setFavorite']>()
const speak = vi.fn<AppProps['speech']['speak']>(async () => undefined)

/** Only the Chrome transport is controlled; all App/session/stream/client behavior is real. */
function client() {
    return createWorkbenchClient(async (request) => {
        requests.push(request)
        if (request.type === 'workbench.settings.get') {
            if (settingsFailure) throw settingsFailure
            return { version: 1, type: 'workbench.settings', payload: settings }
        }
        if (request.type === 'workbench.session.save') {
            saved(request.payload)
            if (saveFailure) throw new Error('synthetic-draft-save-failure')
        }
        if (request.type === 'workbench.handoff.consume') {
            if (consumption) return consumption.promise
            return { version: 1, type: 'workbench.session', consumed: true, payload: { schemaVersion: 2, draft: incoming.snapshot } }
        }
        expect(workbenchSessionSchema.safeParse(data).success).toBe(true)
        return { version: 1, type: 'workbench.session', payload: data }
    })
}

beforeEach(() => {
    vi.stubGlobal('__limidMarkdownLexer__', { lex: lexMarkdown })
    vi.useFakeTimers()
    vi.clearAllMocks()
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    expect(settingsSchema.safeParse(TEST_SETTINGS).success).toBe(true)
    settings = { ...projectWorkbenchSettings(TEST_SETTINGS), rendering: { markdown: false, wordHover: false, lookupAutomatically: false, readLookupAloud: false }, appearance: { theme: 'light', language: 'en', fontSize: 'default', density: 'comfortable', accentColor: null } }
    data = { schemaVersion: 2, draft: { ...initial } }
    saveFailure = false; settingsFailure = undefined; consumption = undefined
    strict = false; suspended = undefined; suspendedRenders = 0; layoutDelivery = undefined
    listeners = new Set(); handlers = []; requests = []; copies = []
    write.mockImplementation((text) => { const pending = deferred<undefined>(); copies.push({ text, pending }); return pending.promise })
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: write } })
    vi.stubGlobal('chrome', {
        windows: { getCurrent: async () => ({ id: 1 }) },
        storage: { onChanged: { addListener: (listener: StorageListener) => listeners.add(listener), removeListener: (listener: StorageListener) => listeners.delete(listener) } },
    })
    props = {
        workbench: client(),
        runtime: { getSettingsProjection: vi.fn(), getSitePolicy: async () => failOpenSitePolicy(), openOptions: vi.fn(), startRegionCapture, setCardPosition: vi.fn() },
        translation: { start: translationStart.mockImplementation((_input, callbacks) => { handlers.push(callbacks); return { requestId: String(handlers.length), cancel: vi.fn() } }), dispose: vi.fn() },
        history: { list: async () => ({ items: [], truncated: false }), stats: async () => ({ count: 0, favoriteCount: 0 }), count: async () => 0, setFavorite, remove: vi.fn(), clear: vi.fn(), subscribe: () => () => undefined },
        vocabulary: { lookup: vi.fn(async () => undefined), collect: collectWord, sample: async () => [], generationWords: async () => [], review: async () => undefined, forget: vi.fn(), list: async () => ({ items: [], truncated: false }), count: async () => 0, clear: vi.fn(), subscribe: () => () => undefined },
        speech: { available: false, voices: async () => [], cancel: vi.fn(), speak },
        uiLanguage: 'en',
    }
    element = document.createElement('div')
    document.body.append(element)
    root = createRoot(element)
})

afterEach(async () => {
    await act(async () => { root?.unmount(); for (const item of copies) item.pending.resolve(undefined) })
    root = undefined
    element.remove()
    vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers()
    if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard)
    else Reflect.deleteProperty(navigator, 'clipboard')
})

function Delivery() {
    useLayoutEffect(() => { layoutDelivery?.() })
    if (suspended) { suspendedRenders += 1; use(suspended) }
    return null
}
function content() {
    const app = <Suspense fallback="Waiting for the test render"><App {...props} /><Delivery /></Suspense>
    return strict ? <StrictMode>{app}</StrictMode> : app
}
async function render() { await act(async () => { root!.render(content()) }) }
function button(name: string): HTMLButtonElement {
    const found = [...element.querySelectorAll('button')].find(node => { const label = (node.getAttribute('aria-label') ?? node.textContent?.trim()); return label === name || name === 'Retry' && label === 'Translate again' })
    if (!found) throw new Error('Missing real App button: ' + name)
    return found
}
function copyButton(): HTMLButtonElement { return element.querySelector<HTMLButtonElement>('.result-actions button')! }
function copied() { return copyButton()?.textContent === 'Copied' }
function failure() { return element.querySelector('.copy-feedback[role="status"]')?.textContent }
function noFeedback() { expect(copied()).toBe(false); expect(failure()).toBeUndefined(); expect(element.textContent).not.toContain(unavailable) }
function expectFailure() {
    expect(copied()).toBe(false); expect(failure()).toBe(unavailable)
    expect(copyButton().disabled).toBe(false)
    expect(element.querySelector('.copy-feedback')?.parentElement).toBe(element.querySelector('.result-toolbar'))
    expect(element.textContent).not.toContain('synthetic-clipboard-secret-error')
}
async function copy() { await act(async () => { copyButton().click() }) }
const notifyPending = async (handoff: Handoff) => { data = { ...data, pending: handoff }; await act(async () => { for (const listener of listeners) listener({ 'workbench.window.1': { newValue: data } }, 'session') }) }
async function click(name: string) { await act(async () => { button(name).click() }) }
async function terminal(index: number, success: boolean) {
    await act(async () => { const pending = copies[index]!.pending; if (success) pending.resolve(undefined); else pending.reject(new Error('synthetic-clipboard-secret-error')) })
}
async function stream(text = 'partial') { await render(); await click('Retry'); await act(async () => { handlers.at(-1)!.onDelta(text) }) }
async function delta(text: string) { await act(async () => { handlers.at(-1)!.onDelta(text) }) }
async function finish(text: string) { await act(async () => { handlers.at(-1)!.onCompleted({ text }) }) }
async function draftFailure() { saveFailure = true; await act(async () => { await vi.advanceTimersByTimeAsync(300) }) }
async function notifySettings() { await act(async () => { for (const listener of listeners) listener({ settings: { newValue: TEST_SETTINGS } }, 'local') }) }
async function fill(text: string) {
    await act(async () => {
        const source = element.querySelector('textarea')!
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(source, text)
        source.dispatchEvent(new Event('input', { bubbles: true }))
    })
}
async function copyWithStatus(status: 'pending' | 'copied' | 'unavailable') {
    await copy()
    if (status !== 'pending') await terminal(copies.length - 1, status === 'copied')
}
/** Preserve the actual DOM's React callback, not a reimplementation of the Copy entry. */
function capturedCopyEntry(): () => void {
    const node = copyButton()
    const key = Object.keys(node).find(name => name.startsWith('__reactProps$'))!
    return (Reflect.get(node, key) as { onClick: () => void }).onClick
}

describe('Panel copy reproduced defects reversed through the actual App', () => {
    it('D1 latest Copy success is not changed by an older failure', async () => {
        await render(); await copy(); await copy(); await terminal(1, true); await terminal(0, false)
        expect(copied()).toBe(true); expect(element.textContent).not.toContain(unavailable)
    })
    it('D2 latest Copy failure is not changed by an older success', async () => {
        await render(); await copy(); await copy(); await terminal(1, false); await terminal(0, true)
        expectFailure()
    })
    it('D3 a new pending Copy clears the previous success immediately', async () => {
        await render(); await copy(); await terminal(0, true); await copy(); noFeedback()
    })
    it('D4 a current failure after a previous success only shows its local safe notice', async () => {
        await render(); await copy(); await terminal(0, true); await copy(); await terminal(1, false); expectFailure()
    })
    it('D5 a successful manual Copy retry removes its old failure', async () => {
        await render(); await copy(); await terminal(0, false); await copy(); await terminal(1, true)
        expect(copied()).toBe(true); expect(element.textContent).not.toContain(unavailable)
    })
    it('D6 a committed delta retires an old Copied feedback', async () => {
        await stream(); await copy(); await terminal(0, true); await delta(' later'); noFeedback()
        expect(element.querySelector('.translation-result')?.textContent).toBe('partial later'); expect(copies[0]!.text).toBe('partial')
    })
    it('D7 an old success after a delta cannot mark text that was never copied', async () => {
        await stream(); await copy(); await delta(' later'); await terminal(0, true); noFeedback()
    })
    it('D8 an old failure after a delta cannot attach its unavailable notice', async () => {
        await stream(); await copy(); await delta(' later'); await terminal(0, false); noFeedback()
    })
    it('D9 a committed delta retires an old unavailable feedback', async () => {
        await stream(); await copy(); await terminal(0, false); await delta(' later'); noFeedback()
    })
    it('D10 copy failure preserves an independently newer real client draft-save failure', async () => {
        await render(); await copy(); await draftFailure(); expect(element.textContent).toContain(draftNotSaved)
        await terminal(0, false); expectFailure(); expect(element.textContent).toContain(draftNotSaved)
    })
    it('D11 same-tick Clear and the real old Copy button makes no empty write', async () => {
        await render(); const oldButton = copyButton()
        await act(async () => { button('Clear input').click(); oldButton.click() })
        expect(write).not.toHaveBeenCalled(); noFeedback()
    })
    it('D12 same-tick consumption and the real old Copy button makes no write while taking', async () => {
        consumption = deferred<unknown>(); data = { ...data, pending: incoming }
        await render(); const oldButton = copyButton()
        await act(async () => { oldButton.click() })
        expect(write).not.toHaveBeenCalled(); expect(requests.filter(item => item.type === 'workbench.handoff.consume')).toHaveLength(1)
        await act(async () => { consumption!.resolve({ version: 1, type: 'workbench.session', consumed: false, payload: data }) })
    })
    it('D13 an old translation source success has no feedback in its replacement', async () => {
        await render(); await copy(); props = { ...props, translation: { ...props.translation, dispose: vi.fn() } }
        await render(); await terminal(0, true); noFeedback()
    })
})

describe('Panel existing synchronous snapshots and task boundaries', () => {
    it('copies current raw Markdown, newline, Unicode and C0 in one call without trimming', async () => {
        await render(); await copy(); expect(write).toHaveBeenCalledExactlyOnceWith(raw); await terminal(0, true)
        expect(copied()).toBe(true); expect(handlers).toHaveLength(0)
    })
    it('keeps a same-tick new delta snapshot through the following layout', async () => {
        await stream(); const oldButton = copyButton()
        await act(async () => { handlers.at(-1)!.onDelta(' later'); oldButton.click() })
        expect(write).toHaveBeenCalledExactlyOnceWith('partial later'); await terminal(0, true); expect(copied()).toBe(true)
    })
    it.each([true, false])('Clear rejects a previous terminal success=%s', async (success) => {
        await render(); await copy(); await click('Clear input'); await terminal(0, success); noFeedback()
    })
    it.each([true, false])('same-text Retry rejects a previous terminal success=%s', async (success) => {
        await render(); await copy(); await click('Retry'); await finish(raw); await terminal(0, success); noFeedback()
        expect(handlers).toHaveLength(1)
    })
    it('same-text completion retains current copied partial', async () => {
        await stream(); await copy(); await terminal(0, true); await finish('partial'); expect(copied()).toBe(true)
    })
    it('Stop retains current copied partial', async () => {
        await stream(); await copy(); await terminal(0, true); await click('Stop'); expect(copied()).toBe(true)
    })
    it('display-only settings and comparison retain current copied text without a request', async () => {
        await render(); await copy(); await terminal(0, true); expect(element.querySelector('.comparison-toggle')).toBeNull()
        settings = { ...settings, appearance: { theme: 'dark', language: 'en', fontSize: 'default', density: 'comfortable', accentColor: null }, rendering: { markdown: true, wordHover: false, lookupAutomatically: false, readLookupAloud: false } }
        await notifySettings(); expect(copied()).toBe(true); expect(document.documentElement.dataset.theme).toBe('dark')
        expect(write).toHaveBeenCalledTimes(1); expect(handlers).toHaveLength(0)
    })
    it('current rejection preserves the result and uses only the safe local notice', async () => {
        await render(); await copy(); await terminal(0, false); expectFailure()
        expect(element.querySelector('.translation-result')?.textContent).toBe(raw)
    })
    it('a synchronous throw follows the same safe failure without an unhandled rejection', async () => {
        write.mockImplementation(() => { throw new Error('synthetic-clipboard-secret-error') })
        await render(); await copy(); expectFailure(); expect(write).toHaveBeenCalledOnce()
    })
    it('current success preserves the unrelated draft-save notice', async () => {
        await render(); await copy(); await draftFailure(); await terminal(0, true)
        expect(copied()).toBe(true); expect(element.textContent).toContain(draftNotSaved)
    })
    it('workbench source replacement rejects the previous Copy', async () => {
        await render(); await copy(); props = { ...props, workbench: client() }; await render(); await terminal(0, true); noFeedback()
    })
    it('an unmounted Copy does not enter a new StrictMode App', async () => {
        await render(); await copy(); await act(async () => { root!.unmount() }); root = createRoot(element); strict = true
        await render(); await terminal(0, true); noFeedback()
    })
    it('Copy adds no Provider, capture, Settings, vocabulary or session mutation', async () => {
        await render(); await act(async () => { await vi.advanceTimersByTimeAsync(300) })
        const before = structuredClone(requests)
        await copy(); await terminal(0, true); await act(async () => { await vi.advanceTimersByTimeAsync(300) })
        expect(requests).toEqual(before); expect(startRegionCapture).not.toHaveBeenCalled()
        expect(collectWord).not.toHaveBeenCalled(); expect(setFavorite).not.toHaveBeenCalled()
        expect(speak).not.toHaveBeenCalled(); expect(handlers).toHaveLength(0)
    })
})

describe('Panel latest operation, snapshots and identical terminal data', () => {
    it.each([true, false])('keeps the latest terminal when the older outcome is also success=%s', async (success) => {
        await render(); await copy(); await copy(); await terminal(1, success); await terminal(0, success)
        if (success) { expect(copied()).toBe(true); expect(failure()).toBeUndefined() }
        else expectFailure()
    })
    it('calls once for each same-tick click before the first await and clears old success', async () => {
        await render(); await copy(); await terminal(0, true)
        const node = copyButton()
        await act(async () => { node.click(); node.click(); expect(write).toHaveBeenCalledTimes(3) })
        noFeedback(); await terminal(2, true); await terminal(1, false); expect(copied()).toBe(true)
    })
    it.each(['pending', 'copied', 'unavailable'] as const)('retires %s on same-length different final text in the first layout', async (status) => {
        await stream(); await copyWithStatus(status)
        let observed = false
        layoutDelivery = () => { layoutDelivery = undefined; noFeedback(); observed = true }
        await act(async () => { handlers.at(-1)!.onCompleted({ text: 'changed' }); root!.render(content()) })
        expect(observed).toBe(true); expect(element.querySelector('.translation-result')?.textContent).toBe('changed')
        if (status === 'pending') { await terminal(0, true); noFeedback() }
    })
    it.each(['pending', 'copied', 'unavailable'] as const)('does not revive a retired %s when A→AB→A has committed', async (status) => {
        await stream(); await copyWithStatus(status); await delta('B'); noFeedback(); await finish('partial'); noFeedback()
        if (status === 'pending') { await terminal(0, true); noFeedback() }
        await copy(); await terminal(1, true); expect(copied()).toBe(true)
    })
    it.each(['pending', 'copied', 'unavailable'] as const)('keeps a new same-tick delta Copy after previous %s', async (status) => {
        await stream(); await copyWithStatus(status); const node = copyButton()
        await act(async () => { handlers.at(-1)!.onDelta('\n新的全文'); node.click(); expect(copies[1]!.text).toBe('partial\n新的全文') })
        await terminal(1, true); expect(copied()).toBe(true)
        if (status === 'pending') { await terminal(0, false); expect(copied()).toBe(true) }
        expect(write).toHaveBeenCalledTimes(2)
    })
    it.each([true, false])('rejects old success=%s after a synchronous delta before React commits', async (success) => {
        await stream(); await copy()
        await act(async () => {
            handlers.at(-1)!.onDelta(' later')
            if (success) copies[0]!.pending.resolve(undefined)
            else copies[0]!.pending.reject(new Error('synthetic-clipboard-secret-error'))
            await Promise.resolve()
        })
        noFeedback()
    })
    for (const status of ['pending', 'copied', 'unavailable'] as const) {
        it.each(['completed', 'failed', 'cancelled', 'Stop', 'resolved', 'started', 'metadata'] as const)(`keeps ${status} for unchanged input/text on %s`, async (event) => {
            await stream(); await copyWithStatus(status)
            await act(async () => {
                const callbacks = handlers.at(-1)!
                if (event === 'completed') callbacks.onCompleted({ text: 'partial' })
                if (event === 'failed') callbacks.onFailed({ code: 'STREAM_INTERRUPTED', message: 'Safe failure.', retryable: true })
                if (event === 'cancelled') callbacks.onCancelled()
                if (event === 'Stop') button('Stop').click()
                if (event === 'resolved') callbacks.onResolved?.({ language: { targetLanguage: 'zh-Hans', sourceKind: 'unknown' as const }, outputRenderingFormat: 'inherit' as const, providerId: 'p1', modelId: 'gpt-4o-mini', actionId: 'translate', effectivePreferences: { reasoning: { mode: 'provider-default' } }, warnings: [] })
                if (event === 'started') callbacks.onStarted?.()
                if (event === 'metadata') callbacks.onCompleted({ text: 'partial', truncated: true, usage: { inputTokens: 0, outputTokens: 1 }, historyWarning: 'history-failed' })
            })
            if (status === 'pending') await terminal(0, true)
            if (status === 'unavailable') expectFailure()
            else expect(copied()).toBe(true)
            expect(handlers).toHaveLength(1); expect(write).toHaveBeenCalledTimes(1); expect(speak).not.toHaveBeenCalled()
        })
    }
    it.each(['failed', 'cancelled'] as const)('allows an explicit Copy of a nonempty %s fragment', async (status) => {
        await stream()
        await act(async () => {
            if (status === 'failed') handlers.at(-1)!.onFailed({ code: 'STREAM_INTERRUPTED', message: 'Safe failure.', retryable: true })
            else handlers.at(-1)!.onCancelled()
        })
        await copy(); expect(write).toHaveBeenCalledExactlyOnceWith('partial'); await terminal(0, true); expect(copied()).toBe(true)
    })
    it.each([['nonempty whitespace', ' \t\n '], ['full 400001-character live result', 'x'.repeat(400_001)]])('copies %s without trimming or clipping', async (_label, text) => {
        await stream(text); await copy(); expect(write).toHaveBeenCalledExactlyOnceWith(text); await terminal(0, true); expect(copied()).toBe(true)
    })
    it.each(['clipboard', 'writeText'] as const)('uses a current safe failure when %s is unavailable', async (missing) => {
        if (missing === 'clipboard') Reflect.deleteProperty(navigator, 'clipboard')
        else Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {} })
        await render(); await copy(); expectFailure(); expect(write).not.toHaveBeenCalled()
        expect(element.querySelector('.translation-result')?.textContent).toBe(raw)
    })
})

describe('Panel task transitions and public notices', () => {
    it.each(['text', 'action', 'source', 'target', 'model', 'provider'] as const)('retires Copy on an actual %s input change', async (field) => {
        if (field === 'model') settings.providers[0]!.models.push({ ...settings.providers[0]!.models[0]!, id: 'other-model' })
        if (field === 'provider') settings.providers.push({ ...settings.providers[0]!, id: 'other-provider', name: 'Other provider' })
        await render(); await copy()
        if (field === 'text') await fill('Different source.')
        else {
            if (field === 'action' || field === 'model' || field === 'provider') await act(async () => element.querySelector<HTMLButtonElement>('.task-options-trigger')!.click())
            await act(async () => {
            const label = { action: 'Action', source: 'From', target: 'To', model: 'Model', provider: 'Provider' }[field]
            const select = [...element.querySelectorAll('button[role="combobox"]')].find(node => node.getAttribute('aria-label') === label)!
            choosePageControl(select, { action: 'polish', source: 'ja', target: 'en', model: 'other-model', provider: 'other-provider' }[field])
        })
        }
        await terminal(0, false); noFeedback(); expect(handlers).toHaveLength(0)
    })
    it.each([true, false])('does not revive an old terminal success=%s when Back/Forward restores identical data', async (success) => {
        await render(); await copy(); await click('Clear input'); await click('Back'); await terminal(0, success); noFeedback()
        expect(element.querySelector('.translation-result')?.textContent).toBe(raw); expect(handlers).toHaveLength(0)
        await copy(); await terminal(1, true); expect(copied()).toBe(true)
        await click('Forward'); await click('Back'); noFeedback()
    })
    it('reconciles removed configuration through the original token and preserves the original result', async () => {
        await render(); await copy()
        settings = { ...settings, providers: [{ ...settings.providers[0]!, id: 'replacement', defaultModelId: 'replacement-model', models: [{ id: 'replacement-model' }] }], defaultProviderId: 'replacement' }
        await notifySettings(); await terminal(0, true); noFeedback()
        expect(element.querySelector('.translation-result')?.textContent).toBe(raw); expect(handlers).toHaveLength(0)
        expect(element.textContent).not.toContain('has been updated')
    })
    it.each(['before', 'during', 'after'] as const)('keeps a real session failure arriving %s Copy through failure, retry success and delta', async (timing) => {
        await stream()
        if (timing === 'before') await draftFailure()
        await copy()
        if (timing === 'during') await draftFailure()
        await terminal(0, false)
        if (timing === 'after') await draftFailure()
        expectFailure(); expect(element.textContent).toContain(draftNotSaved)
        await copy(); expect(failure()).toBeUndefined(); expect(element.textContent).toContain(draftNotSaved)
        await terminal(1, true); expect(copied()).toBe(true); expect(element.textContent).toContain(draftNotSaved)
        await delta(' later'); noFeedback(); expect(element.textContent).toContain(draftNotSaved)
    })
    it('keeps configuration, translation and history errors independent from Copy', async () => {
        await stream(); await act(async () => { handlers.at(-1)!.onFailed({ code: 'STREAM_INTERRUPTED', message: 'Safe stream error.', retryable: true }) })
        settingsFailure = new Error('synthetic-settings-secret'); await notifySettings()
        const alerts = [...element.querySelectorAll('[role="alert"]')].map(node => node.textContent)
        expect(alerts).toHaveLength(2)
        await copy(); await terminal(0, false); expectFailure()
        expect([...element.querySelectorAll('[role="alert"]')].map(node => node.textContent)).toEqual(alerts)
        await copy(); await terminal(1, true); expect(copied()).toBe(true)
        expect([...element.querySelectorAll('[role="alert"]')].map(node => node.textContent)).toEqual(alerts)
        expect(element.textContent).not.toContain('synthetic-settings-secret')
    })
    it('keeps the actual unsaved-history warning beside the local copy failure', async () => {
        await stream(); await act(async () => { handlers.at(-1)!.onCompleted({ text: 'partial', historyWarning: 'history-failed' }) })
        const warning = element.querySelector('.history-save-warning')?.textContent
        expect(warning).toContain('saving it to history failed')
        await copy(); await terminal(0, false); expectFailure(); expect(element.querySelector('.history-save-warning')?.textContent).toBe(warning)
    })
    it.each([true, false])('allows an already-issued success=%s during failed consumption and keeps the current task', async (success) => {
        consumption = deferred<unknown>()
        await render(); await copy(); await notifyPending(incoming); await terminal(0, success)
        if (success) expect(copied()).toBe(true)
        else expect(failure()).toBe(unavailable)
        expect(copyButton().disabled).toBe(true)
        await act(async () => { consumption!.reject(new Error('synthetic-consume-secret')) })
        expect(element.querySelector('[role="alert"]')?.textContent).toContain('receive')
        if (success) expect(copied()).toBe(true)
        else expectFailure()
        await copy(); await terminal(1, true); expect(copied()).toBe(true)
        expect(element.querySelector('[role="alert"]')?.textContent).toContain('receive')
    })
    it.each([true, false])('retires an already-issued success=%s only after consumption really opens a new task', async (success) => {
        consumption = deferred<unknown>()
        await render(); await copy(); await notifyPending(incoming)
        await act(async () => { consumption!.resolve({ version: 1, type: 'workbench.session', consumed: true, payload: { schemaVersion: 2, draft: incoming.snapshot } }) })
        await terminal(0, success); noFeedback(); expect(element.querySelector('.translation-result')?.textContent).toBe(incoming.snapshot.result)
        await copy(); await terminal(1, true); expect(copied()).toBe(true)
        expect(element.textContent).not.toContain('Task received')
    })
})

describe('Panel actual source and layout lifetimes', () => {
    for (const changed of ['workbench', 'translation'] as const) {
        it.each([true, false])(`rejects old entry and terminal success=%s after ${changed} A→B→A`, async (success) => {
            await render(); await copy(); const oldEntry = capturedCopyEntry(); const previous = props[changed]
            if (changed === 'workbench') props.workbench = client()
            else props.translation = { ...props.translation, dispose: vi.fn() }
            await render()
            if (changed === 'workbench') props.workbench = previous as AppProps['workbench']
            else props.translation = previous as AppProps['translation']
            await render(); await act(async () => { oldEntry() }); expect(write).toHaveBeenCalledTimes(1)
            await copy(); await terminal(1, true); await terminal(0, success); expect(copied()).toBe(true); expect(failure()).toBeUndefined()
        })
        it.each([true, false])(`rejects actual old button and terminal success=%s in suspended ${changed} render before cleanup`, async (success) => {
            await render(); await copy(); const oldButton = copyButton(); const previousListeners = [...listeners]
            const gate = deferred<undefined>()
            if (changed === 'workbench') props.workbench = client()
            else props.translation = { ...props.translation, dispose: vi.fn() }
            suspended = gate.promise
            await act(async () => { startTransition(() => { root!.render(content()) }) })
            expect(suspendedRenders).toBeGreaterThan(0); expect(previousListeners.every(listener => listeners.has(listener))).toBe(true)
            await act(async () => { oldButton.click() }); expect(write).toHaveBeenCalledTimes(1)
            await terminal(0, success); noFeedback()
            suspended = undefined; await act(async () => { gate.resolve(undefined) })
            noFeedback(); await copy(); await terminal(1, true); expect(copied()).toBe(true)
        })
    }
    it.each(['copied', 'unavailable'] as const)('hides old %s in the new layout before translation passive cleanup', async (status) => {
        await render(); await copyWithStatus(status); const oldEntry = capturedCopyEntry(); const previousDispose = vi.spyOn(props.translation, 'dispose')
        props.translation = { ...props.translation, dispose: vi.fn() }; let observed = false
        layoutDelivery = () => {
            layoutDelivery = undefined; expect(previousDispose).not.toHaveBeenCalled(); noFeedback()
            oldEntry(); expect(write).toHaveBeenCalledTimes(1); observed = true
        }
        await render(); expect(observed).toBe(true); expect(previousDispose).toHaveBeenCalledOnce()
        await copy(); await terminal(1, true); expect(copied()).toBe(true)
    })
    it.each([true, false])('pagehide rejects the old entry and terminal success=%s', async (success) => {
        await render(); await copy(); const oldEntry = capturedCopyEntry()
        await act(async () => { window.dispatchEvent(new Event('pagehide')); oldEntry() })
        expect(write).toHaveBeenCalledTimes(1); await terminal(0, success); noFeedback()
        await copy(); await terminal(1, true); expect(copied()).toBe(true)
    })
    it.each([true, false])('StrictMode replacement and late startup cannot adopt old Copy success=%s', async (success) => {
        strict = true; await render(); await copy(); const oldEntry = capturedCopyEntry()
        props.workbench = client(); await render(); await act(async () => { oldEntry() }); expect(write).toHaveBeenCalledTimes(1)
        await terminal(0, success); noFeedback(); await copy(); await terminal(1, true); expect(copied()).toBe(true)
    })
    it('makes no copy from an old ready button while a new workbench bootstrap is not ready', async () => {
        await render(); const oldEntry = capturedCopyEntry(); props.workbench = client(); settingsFailure = new Error('synthetic-settings-secret')
        await render(); await act(async () => { oldEntry() }); expect(write).not.toHaveBeenCalled()
        expect(element.textContent).toContain('configuration'); expect(element.querySelector('.result-actions')).toBeNull()
    })
    it.each(['runtime', 'history', 'vocabulary', 'speech'] as const)('does not invalidate a Copy for ordinary %s prop replacement', async (changed) => {
        await render(); await copy(); await terminal(0, true)
        if (changed === 'runtime') props.runtime = { ...props.runtime }
        if (changed === 'history') props.history = { ...props.history }
        if (changed === 'vocabulary') props.vocabulary = { ...props.vocabulary }
        if (changed === 'speech') props.speech = { ...props.speech }
        await render(); expect(copied()).toBe(true); expect(write).toHaveBeenCalledTimes(1); expect(handlers).toHaveLength(0)
    })
})

describe('Panel local status, display and focus', () => {
    it.each(['copied', 'unavailable'] as const)('keeps %s, the same result and focus while adopting all three visual values', async (status) => {
        await render()
        await copyWithStatus(status)
        const result = element.querySelector('.translation-result')
        const source = element.querySelector('textarea')!
        const original = source.value
        source.focus()
        const before = requests.filter((request) => request.type !== 'workbench.settings.get')
        settings = { ...settings, appearance: { ...settings.appearance, fontSize: 'large', density: 'compact', accentColor: '#ffffff' } }
        await notifySettings()
        expect(document.documentElement.dataset.fontSize).toBe('large')
        expect(document.documentElement.dataset.density).toBe('compact')
        expect(document.documentElement.dataset.accent).toBe('custom')
        expect(element.querySelector('.translation-result')).toBe(result)
        expect(result!.textContent).toBe(raw)
        expect(source.value).toBe(original)
        expect(document.activeElement).toBe(source)
        if (status === 'copied') expect(copied()).toBe(true)
        else expectFailure()
        expect(requests.filter((request) => request.type !== 'workbench.settings.get')).toEqual(before)
        expect(write).toHaveBeenCalledTimes(1)
        expect(handlers).toHaveLength(0)
        expect(collectWord).not.toHaveBeenCalled()
        expect(speak).not.toHaveBeenCalled()
    })
    for (const status of ['copied', 'unavailable'] as const) {
        it.each(['History', 'Vocabulary'] as const)(`hides ${status} with Workspace and restores its still-current feedback after %s`, async (tab) => {
            await render(); await copyWithStatus(status); await click(tab)
            expect(element.querySelector('.result-actions')).toBeNull(); expect(element.querySelector('.copy-feedback')).toBeNull()
            await click('Translate workspace')
            if (status === 'copied') expect(copied()).toBe(true)
            else expectFailure()
            expect(write).toHaveBeenCalledTimes(1); expect(handlers).toHaveLength(0)
        })
    }
    it('retranslates current copy feedback on a display save and preserves the single result renderer', async () => {
        await render(); await copy(); await terminal(0, false); const result = element.querySelector('.translation-result')
        expect(element.querySelector('.comparison-toggle')).toBeNull()
        settings = { ...settings, appearance: { theme: 'dark', language: 'zh-CN', fontSize: 'default', density: 'comfortable', accentColor: null }, speech: { rate: 1.7, voices: [] } }
        await notifySettings()
        expect(failure()).toBe('无法复制。请选中结果后手动复制。')
        expect(element.querySelector('.translation-result')).toBe(result); expect(document.documentElement.dataset.theme).toBe('dark')
        await copy(); await terminal(1, true); expect(copyButton().textContent).toBe('已复制'); expect(failure()).toBeUndefined()
        expect(write).toHaveBeenCalledTimes(2); expect(handlers).toHaveLength(0); expect(speak).not.toHaveBeenCalled()
    })
    it('does not take focus for current failure, retry success or background display adoption', async () => {
        await render(); copyButton().focus(); await copy(); await terminal(0, false); expect(document.activeElement).toBe(copyButton())
        const source = element.querySelector('textarea')!; source.focus(); await copy(); await terminal(1, true)
        expect(document.activeElement).toBe(source); await notifySettings(); expect(document.activeElement).toBe(source)
    })
})
