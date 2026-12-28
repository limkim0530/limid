import { preparePageSelectDom } from '../../test-utils/page-controls'
import { projectWorkbenchSettings, type Handoff, type HistoryItemV1, type WorkbenchRequest, type WorkbenchSession, type WorkbenchSnapshot } from '@limid/contracts'
import type { BackupReminderState } from '@limid/contracts/backup-reminder'
import { act, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App, type AppProps } from '../../../entrypoints/sidepanel/App'
import { ImageDialog } from '../../../entrypoints/sidepanel/ImageDialog'
import type { BackupReminderClient } from '../../platform/chrome/runtime/backup-reminder-client'
import { failOpenSitePolicy } from '../../platform/chrome/runtime/runtime-request-client'
import type { TranslationStreamHandlers } from '../../platform/chrome/runtime/translation-port-client'
import type { ProviderOptionsNavigator } from '../../platform/chrome/runtime/options-provider-navigation'
import { createWorkbenchClient } from '../../platform/chrome/runtime/workbench-client'
import { TEST_SETTINGS } from '../../test-utils/fakes'
import { lexMarkdown } from '../markdown/lex-markdown'
import { vocabularyItem } from '../../test-utils/vocabulary'

const initial: WorkbenchSnapshot = { outputRenderingFormat: 'inherit' as const, text: 'Original <script>literal</script>\nnext line', sourceLanguage: 'en', targetLanguage: 'zh-Hans', providerId: 'p1', modelId: 'gpt-4o-mini', actionId: 'translate', result: 'Saved result', status: 'completed', resultTruncated: false }
const incoming: Handoff = { id: 'first-handoff', createdAt: 1, snapshot: { ...initial, text: 'Incoming original', result: 'Incoming result' } }
const archived: HistoryItemV1 = {
    schemaVersion: 1, id: 'archived', dedupeKey: 'a'.repeat(64), createdAt: 1, updatedAt: 2, favorite: true,
    text: 'Archived original\nsecond line', result: 'Archived translation\nsecond line', sourceLanguage: 'en',
    targetLanguage: 'zh-Hans', actionId: 'translate', actionName: 'Translate', providerId: 'p1', providerName: 'Provider',
    modelId: 'gpt-4o-mini', surface: 'workbench', outputRenderingFormat: 'text',
}
type StorageListener = (changes: Record<string, chrome.storage.StorageChange>, area: string) => void

let root: Root
let element: HTMLDivElement
let props: AppProps
let listeners: Set<StorageListener>
let callbacks: TranslationStreamHandlers[]
let speechSignals: AbortSignal[]
let saved: WorkbenchSnapshot[]
let data: WorkbenchSession
let settingsFailure: Error | undefined
const consume = vi.fn<(request: WorkbenchRequest) => Promise<unknown>>()
const cancel = vi.fn()

vi.mock('../../../entrypoints/sidepanel/ImageDialog', () => ({ ImageDialog: vi.fn(() => <div data-image-dialog />) }))

function deferred<T>() {
    let resolve!: (value: T) => void
    let reject!: (reason: unknown) => void
    const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
    return { promise, resolve, reject }
}

/** Models the navigation adapter's pre-open subscription and checks the caller's lifetime after opening. */
function optionsNavigator(locate: () => Promise<'selected' | 'busy'>): ProviderOptionsNavigator {
    const show: ProviderOptionsNavigator['showProviders'] = async (current, open, signal) => {
        await open?.()
        return current() && !signal?.aborted ? locate() : undefined
    }
    return { showProviders: show, showVocabulary: show, showData: show }
}

describe('saved look before the settings arrive', () => {
    it('opens in the saved look, then follows the settings and replaces an outdated copy', async () => {
        const held = deferred<ReturnType<typeof projectWorkbenchSettings>>(), settings = projectWorkbenchSettings(TEST_SETTINGS)
        const appearance = { theme: 'light', language: 'en', fontSize: 'default', density: 'comfortable', accentColor: null } as const
        props.workbench.settings = vi.fn(() => held.promise)
        const write = vi.fn()
        props.savedAppearance = { read: () => ({ theme: 'dark', language: 'zh-CN', fontSize: 'large', density: 'compact', accentColor: '#aa00ff' }), write }
        const page = () => { const { lang, dataset } = document.documentElement; return [lang, dataset.theme, dataset.fontSize, dataset.density, dataset.accent] }
        await render()
        expect(page()).toEqual(['zh-CN', 'dark', 'large', 'compact', 'custom'])
        expect(element.querySelector('nav.workspace-tabs')?.textContent).toMatch(/[\u4e00-\u9fff]/)
        expect(write).not.toHaveBeenCalled()
        await act(async () => { held.resolve({ ...settings, appearance }) })
        expect(page()).toEqual(['en', 'light', 'default', 'comfortable', undefined])
        expect(write).toHaveBeenCalledExactlyOnceWith(appearance)
    })
})

describe('backup reminder', () => {
    const DAY = 24 * 60 * 60_000
    function reminder(first: BackupReminderState) {
        const state = { answer: first, listener: undefined as (() => void) | undefined }
        const client = {
            check: vi.fn(async () => state.answer),
            snooze: vi.fn(async () => { state.answer = { due: false, changed: 0 } }),
            snoozeSync: vi.fn(async () => { const { sync: _sync, ...rest } = state.answer; state.answer = rest }),
            stop: vi.fn(async () => { state.answer = { due: false, changed: 0 } }),
            subscribe: (listener: () => void) => { state.listener = listener; return () => { state.listener = undefined } },
        } satisfies BackupReminderClient
        props.backupReminder = client
        return { client, state, changed: async () => { await act(async () => { state.listener?.() }) } }
    }
    const notice = () => element.querySelector('.backup-reminder')

    it('says what is missing since when, leaves the task usable and goes away after a backup', async () => {
        vi.setSystemTime(1_800_000_000_000)
        const { client, state, changed } = reminder({ due: true, changed: 35, backedUpAt: 1_800_000_000_000 - 42 * DAY - 1 })
        await render(true)
        expect(notice()?.querySelector('p')?.textContent).toBe('35 words and starred entries are not backed up yet. Your last backup was 42 days ago.')
        await fill('Text next to the reminder')
        await click('Translate')
        expect(callbacks).toHaveLength(1)
        await click('History')
        expect(notice()).not.toBeNull()
        const calls = client.check.mock.calls.length
        state.answer = { due: false, changed: 0, backedUpAt: Date.now() }
        await changed()
        expect(client.check).toHaveBeenCalledTimes(calls + 1)
        expect(notice()).toBeNull()
    })

    it('opens Data in the settings and keeps the reminder until there is a backup', async () => {
        reminder({ due: true, changed: 0 })
        const located: string[] = [], openOptions = vi.fn(async () => undefined)
        props.runtime.openOptions = openOptions
        const navigator = optionsNavigator(async () => 'selected')
        props.providersNavigation = { ...navigator, showData: async (...args) => { located.push('data'); return navigator.showData(...args) } }
        await render()
        expect(notice()?.querySelector('p')?.textContent).toBe('Your settings, history and vocabulary have never been backed up.')
        await click('Back up')
        expect(located).toEqual(['data'])
        expect(openOptions).toHaveBeenCalledOnce()
        expect(notice()).not.toBeNull()
    })

    it('puts a sync problem first, and the backup after it', async () => {
        vi.setSystemTime(1_800_000_000_000)
        const overdue = { due: true, changed: 25 }
        const { client, state, changed } = reminder({ ...overdue, sync: { problem: 'conflict' } })
        await render()
        const text = () => notice()?.querySelector('p')?.textContent
        expect(text()).toBe('Two devices changed the same settings. Choose which version to keep.')
        expect(notice()?.querySelectorAll('button')).toHaveLength(2)
        button('Open sync settings')
        state.answer = { ...overdue, sync: { problem: 'failed', syncedAt: 1_799_900_000_000 } }
        await changed()
        expect(text()).toBe(`Sync has a problem. It last succeeded on ${new Date(1_799_900_000_000).toLocaleString('en', { dateStyle: 'medium', timeStyle: 'short' })}.`)
        state.answer = { ...overdue, sync: { problem: 'failed' } }
        await changed()
        expect(text()).toBe('Sync has a problem and has not succeeded yet.')
        await click('Remind me tomorrow')
        expect(client.snoozeSync).toHaveBeenCalledOnce()
        expect(client.snooze).not.toHaveBeenCalled()
        await changed()
        expect(text()).toBe('25 words and starred entries are neither synced nor backed up.')
        await click('Remind me in 30 days')
        expect(client.snooze).toHaveBeenCalledOnce()
        expect(notice()).toBeNull()
    })

    it.each([['postpones', 'Remind me in 30 days', 'snooze'], ['turns off', 'Don’t remind me', 'stop']] as const)('%s at once and hands the focus to the current section tab', async (_case, name, method) => {
        const { client } = reminder({ due: true, changed: 0 })
        await render()
        expect(Array.from(notice()!.querySelectorAll('button')).map((item) => item.textContent)).toEqual(['Back up', 'Remind me in 30 days', 'Don’t remind me'])
        button(name).focus()
        await click(name)
        expect([client.snooze, client.stop].map(({ mock }) => mock.calls.length)).toEqual(method === 'snooze' ? [1, 0] : [0, 1])
        expect(notice()).toBeNull()
        expect(document.activeElement).toBe(button('Translate workspace'))
    })

    it('shows nothing when it is not due or cannot be read, and stops listening with the panel', async () => {
        const { client, state, changed } = reminder({ due: false, changed: 0 })
        await render()
        expect(notice()).toBeNull()
        client.check.mockRejectedValueOnce(new Error('no worker'))
        await changed()
        expect(notice()).toBeNull()
        expect(element.querySelector('[role="alert"]')).toBeNull()
        await act(async () => { root.unmount() })
        expect(state.listener).toBeUndefined()
        root = createRoot(element)
    })
})

describe('Vocabulary settings navigation', () => {
    it('claims clicks once, reports busy and retries into Vocabulary', async () => {
        const held = deferred<undefined>(), locate = vi.fn<ProviderOptionsNavigator['showVocabulary']>()
        const open = vi.fn<() => Promise<void>>().mockImplementationOnce(() => held.promise).mockResolvedValue(undefined)
        locate.mockImplementation(async (current, launch, signal) => { await launch?.(); return current() && !signal?.aborted ? 'busy' : undefined })
        props.runtime.openOptions = open
        props.providersNavigation = { ...optionsNavigator(async () => 'selected'), showVocabulary: locate }
        await render(); await click('Vocabulary')
        const trigger = button('Vocabulary settings')
        await act(async () => { trigger.focus(); trigger.click(); trigger.click() })
        expect(open).toHaveBeenCalledOnce(); expect(locate).toHaveBeenCalledOnce(); expect(trigger.disabled).toBe(true)
        await act(async () => held.resolve(undefined))
        expect(element.textContent).toContain('Settings is busy. Try again when the current operation finishes.')
        locate.mockImplementation(async (current, launch) => { await launch?.(); return current() ? 'selected' : undefined })
        await click('Vocabulary settings')
        expect(open).toHaveBeenCalledTimes(2); expect(locate).toHaveBeenCalledTimes(2)
        expect(element.textContent).not.toContain('Settings is busy')
        expect(callbacks).toHaveLength(0)
        expect(saved).toHaveLength(0)
    })

    it.each(['view', 'generation'])('aborts an old settings intent after leaving its %s source and permits a new entry', async boundary => {
        const held = deferred<undefined>(), locate = vi.fn<ProviderOptionsNavigator['showVocabulary']>()
        let signal: AbortSignal | undefined
        locate.mockImplementation(async (current, open, lifetime) => { signal = lifetime; await open?.(); return current() ? 'busy' : undefined })
        props.runtime.openOptions = vi.fn(() => held.promise)
        props.providersNavigation = { ...optionsNavigator(async () => 'selected'), showVocabulary: locate }
        await render(); await click('Vocabulary'); await click('Vocabulary settings')
        if (boundary === 'view') await click('Translate workspace')
        else await click('Write with vocabulary')
        expect(signal?.aborted).toBe(true)
        await act(async () => held.resolve(undefined))
        if (boundary === 'generation') {
            await act(async () => element.querySelector<HTMLButtonElement>('.generation-close')!.click())
            expect(button('Vocabulary settings').disabled).toBe(false)
            await click('Translate workspace')
        }
        expect(source().value).toBe(initial.text)
        expect(element.textContent).not.toContain('Settings is busy')
        expect(callbacks).toHaveLength(0)
    })
})

beforeEach(() => {
    vi.stubGlobal('__limidMarkdownLexer__', { lex: lexMarkdown })
    preparePageSelectDom()
    vi.useFakeTimers()
    vi.clearAllMocks()
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    listeners = new Set()
    callbacks = []
    speechSignals = []
    saved = []
    data = { schemaVersion: 2, draft: { ...initial } }
    settingsFailure = undefined
    vi.stubGlobal('chrome', {
        windows: { getCurrent: async () => ({ id: 1 }) },
        storage: { onChanged: { addListener: (listener: StorageListener) => listeners.add(listener), removeListener: (listener: StorageListener) => listeners.delete(listener) } },
    })
    const settings = { ...projectWorkbenchSettings(TEST_SETTINGS), rendering: { markdown: false, wordHover: false, lookupAutomatically: false, readLookupAloud: false }, appearance: { theme: 'light' as const, language: 'en' as const, fontSize: 'default', density: 'comfortable', accentColor: null } }
    consume.mockImplementation(async () => ({ version: 1, type: 'workbench.session', consumed: true, payload: { schemaVersion: 2, draft: incoming.snapshot } }))
    props = {
        workbench: createWorkbenchClient(async (request) => {
            if (request.type === 'workbench.settings.get') {
                if (settingsFailure) throw settingsFailure
                return { version: 1, type: 'workbench.settings', payload: settings }
            }
            if (request.type === 'workbench.session.save') saved.push(request.payload)
            if (request.type === 'workbench.handoff.consume') return consume(request)
            return { version: 1, type: 'workbench.session', payload: data }
        }),
        runtime: { getSettingsProjection: vi.fn(), getSitePolicy: async () => failOpenSitePolicy(), openOptions: vi.fn(), startRegionCapture: vi.fn(), setCardPosition: vi.fn() },
        translation: { start: (_input, handlers) => { callbacks.push(handlers); return { requestId: String(callbacks.length), cancel } }, dispose: vi.fn() },
        history: { list: async () => ({ items: [], truncated: false }), stats: async () => ({ count: 0, favoriteCount: 0 }), count: async () => 0, setFavorite: vi.fn(), remove: vi.fn(), clear: vi.fn(), subscribe: () => () => undefined },
        vocabulary: { lookup: async () => undefined, collect: vi.fn(), sample: async () => [], generationWords: async () => [], review: async () => undefined, forget: vi.fn(), list: async () => ({ items: [], truncated: false }), count: async () => 0, clear: vi.fn(), subscribe: () => () => undefined },
        speech: { available: true, voices: async () => [], cancel: vi.fn(), speak: (_request, signal) => { speechSignals.push(signal); return new Promise<void>((resolve) => { signal.addEventListener('abort', () => resolve(), { once: true }) }) } },
        uiLanguage: 'en',
    }
    element = document.createElement('div')
    document.body.append(element)
    root = createRoot(element)
})

afterEach(async () => {
    await act(async () => { root.unmount() })
    element.remove()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    vi.useRealTimers()
})

const render = async (strict = false) => { await act(async () => { root.render(strict ? <StrictMode><App {...props} /></StrictMode> : <App {...props} />) }) }
const source = () => element.querySelector('textarea')!
const result = () => element.querySelector('.translation-result')
function button(text: string): HTMLButtonElement {
    const found = Array.from(element.querySelectorAll('button')).find((node) => { const label = node.getAttribute('aria-label') ?? node.textContent?.trim(); return label === text || text === 'Retry' && label === 'Translate again' })
    if (!found) throw new Error(`Missing button: ${text}`)
    return found
}
const click = async (text: string) => { await act(async () => { button(text).click() }) }
const fill = async (text: string) => {
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(source(), text)
        source().dispatchEvent(new Event('input', { bubbles: true }))
    })
}
function retainedClick(node: HTMLButtonElement): () => void {
    const key = Object.keys(node).find(key => key.startsWith('__reactProps'))!
    const callback = (node as unknown as Record<string, { onClick: (event: { currentTarget: HTMLButtonElement }) => void }>)[key]!.onClick
    return () => callback({ currentTarget: node })
}
const pending = async (handoff: Handoff) => {
    await act(async () => {
        for (const listener of listeners) listener({ 'workbench.window.1': { newValue: { schemaVersion: 2, pending: handoff } } }, 'session')
    })
}

describe('image draft ownership', () => {
    const currentDialog = () => vi.mocked(ImageDialog).mock.calls.at(-1)![0]

    it('consumes a correction once, normalizes line breaks and preserves the old completed task', async () => {
        await render()
        await click('Recognize text in image')
        const { accept } = currentDialog()
        await click('Translate')
        expect(callbacks).toHaveLength(0)
        await act(async () => { accept('New\r\nsource\rtext'); accept('Duplicate source') })
        expect(source().value).toBe('New\nsource\ntext')
        expect(document.activeElement).toBe(source())
        expect(saved.filter(snapshot => snapshot.text === 'New\nsource\ntext')).toHaveLength(1)
        expect(saved.some(snapshot => snapshot.text === 'Duplicate source')).toBe(false)
        expect(callbacks).toHaveLength(0)
        await click('Back')
        expect(source().value).toBe(initial.text)
        expect(result()?.textContent).toBe(initial.result)
        expect(button('Back').disabled).toBe(true)
    })

    it('keeps a newly opened dialog when callbacks from a closed dialog arrive', async () => {
        await render()
        await click('Recognize text in image')
        const old = currentDialog()
        await act(async () => old.cancel())
        expect(document.activeElement).toBe(button('Recognize text in image'))
        await click('Recognize text in image')
        const current = currentDialog()
        await act(async () => { old.accept('Obsolete'); old.cancel() })
        expect(element.querySelector('[data-image-dialog]')).not.toBeNull()
        expect(source().value).toBe(initial.text)
        await act(async () => current.accept('Current source'))
        expect(source().value).toBe('Current source')
        expect(callbacks).toHaveLength(0)
    })

    it('retires the dialog before consuming a handoff and never lets an old callback change it', async () => {
        const gate = deferred<unknown>()
        consume.mockReturnValueOnce(gate.promise)
        await render(); await click('Recognize text in image')
        const old = currentDialog()
        await pending(incoming)
        expect(element.querySelector('[data-image-dialog]')).toBeNull()
        await act(async () => old.accept('Obsolete during handoff'))
        expect(saved.some(snapshot => snapshot.text.startsWith('Obsolete'))).toBe(false)
        await act(async () => gate.resolve({ version: 1, type: 'workbench.session', consumed: true, payload: { schemaVersion: 2, draft: incoming.snapshot } }))
        const focus = document.activeElement
        await act(async () => { old.accept('Obsolete after handoff'); old.cancel() })
        expect(source().value).toBe(incoming.snapshot.text)
        expect(document.activeElement).toBe(focus)
        expect(saved.some(snapshot => snapshot.text.startsWith('Obsolete'))).toBe(false)
        expect(callbacks).toHaveLength(0)
    })
})

describe('provider settings intent', () => {
    const toggle = () => element.querySelector<HTMLButtonElement>('.task-options-trigger')!
    const manage = () => element.querySelector<HTMLButtonElement>('.task-options-manage button')!
    const status = () => element.querySelector('.task-options-manage [role="status"]')?.textContent
    const disclose = async () => { await act(async () => { toggle().click() }) }

    it('owns same-tick clicks, restores current focus after failure and retries explicitly', async () => {
        const held = deferred<undefined>()
        const opening = vi.fn<() => Promise<void>>().mockImplementationOnce(() => held.promise).mockResolvedValue(undefined)
        const locate = vi.fn(async () => 'selected' as const)
        props.runtime.openOptions = opening
        props.providersNavigation = optionsNavigator(locate)
        await render()
        await disclose()
        const control = manage()
        await act(async () => { control.focus(); control.click(); control.click() })
        expect(opening).toHaveBeenCalledTimes(1)
        expect(control.disabled).toBe(true)
        expect(control.getAttribute('aria-busy')).toBe('true')
        expect(status()).toBeUndefined()
        expect(locate).not.toHaveBeenCalled()
        await act(async () => { held.reject(new Error('Chrome could not open Settings')) })
        expect(status()).toBe('Could not open provider settings. Try again.')
        expect(control.disabled).toBe(false)
        expect(document.activeElement).toBe(control)
        await act(async () => { control.click() })
        expect(opening).toHaveBeenCalledTimes(2)
        expect(locate).toHaveBeenCalledTimes(1)
        expect(status()).toBeUndefined()
        expect(source().value).toBe(initial.text)
        expect(result()?.textContent).toBe(initial.result)
        expect(callbacks).toHaveLength(0)
    })

    it.each((['close-reopen', 'tab', 'edit', 'start', 'replace-task', 'runtime', 'navigator', 'unmount'] as const)
        .flatMap(kind => [{ kind, success: true }, { kind, success: false }]))('retires a late open after $kind (success: $success)', async ({ kind, success }) => {
        const held = deferred<undefined>()
        const opening = vi.fn(() => held.promise)
        const locate = vi.fn(async () => 'busy' as const)
        props.runtime.openOptions = opening
        props.providersNavigation = optionsNavigator(locate)
        props.history.list = async () => ({ items: [archived], truncated: false })
        props.history.count = async () => 1
        await render(true)
        await disclose()
        await act(async () => { manage().click() })
        if (kind === 'close-reopen') { await disclose(); await disclose() }
        if (kind === 'tab') { await click('History'); await click('Translate workspace') }
        if (kind === 'edit') await fill('A new task draft')
        if (kind === 'start') await click('Translate')
        if (kind === 'replace-task') { await click('History'); await openSavedEntry(archived.id) }
        if (kind === 'runtime') { props.runtime = { ...props.runtime }; await render(true) }
        if (kind === 'navigator') { props.providersNavigation = optionsNavigator(locate); await render(true) }
        if (kind === 'unmount') await act(async () => { root.render(<></>) })
        await act(async () => { if (success) held.resolve(undefined); else held.reject(new Error('Retired open failure')) })
        expect(locate).not.toHaveBeenCalled()
        expect(element.textContent).not.toContain('Could not open provider settings')
        expect(element.textContent).not.toContain('Settings opened. Try again')
        expect(status()).toBeUndefined()
    })

    it('keeps a newer disclosure operation when an older open finishes', async () => {
        const old = deferred<undefined>(), current = deferred<'busy'>()
        const opening = vi.fn<() => Promise<void>>().mockImplementationOnce(() => old.promise).mockResolvedValue(undefined)
        const locate = vi.fn(() => current.promise)
        props.runtime.openOptions = opening
        props.providersNavigation = optionsNavigator(locate)
        await render()
        await disclose()
        await act(async () => { manage().click() })
        await disclose()
        await disclose()
        await act(async () => { manage().click() })
        expect(opening).toHaveBeenCalledTimes(2)
        expect(locate).toHaveBeenCalledTimes(1)
        await act(async () => { old.reject(new Error('Old failure')) })
        expect(manage().disabled).toBe(true)
        expect(status()).toBeUndefined()
        await act(async () => { current.resolve('busy') })
        expect(manage().disabled).toBe(false)
        expect(status()).toBe('Settings opened. Try again when the current operation finishes.')
    })

    it('preserves a user’s moved focus after a busy locator reply', async () => {
        const held = deferred<'busy'>()
        const locate = vi.fn(() => held.promise)
        props.runtime.openOptions = vi.fn(async () => undefined)
        props.providersNavigation = optionsNavigator(locate)
        await render()
        await disclose()
        await act(async () => { manage().focus(); manage().click() })
        await act(async () => { source().focus() })
        await act(async () => { held.resolve('busy') })
        expect(document.activeElement).toBe(source())
        await disclose()
        expect(status()).toBeUndefined()
    })

    it('does not adopt a locator reply in a reopened disclosure', async () => {
        const held = deferred<'busy'>()
        const locate = vi.fn(() => held.promise)
        props.runtime.openOptions = vi.fn(async () => undefined)
        props.providersNavigation = optionsNavigator(locate)
        await render()
        await disclose()
        await act(async () => { manage().click() })
        expect(locate).toHaveBeenCalledTimes(1)
        await disclose()
        await disclose()
        await act(async () => { held.resolve('busy') })
        expect(manage().disabled).toBe(false)
        expect(status()).toBeUndefined()
        expect(source().value).toBe(initial.text)
    })
})

function side(type: string, target: EventTarget, button = 3): MouseEvent {
    const event = new MouseEvent(type, { bubbles: true, composed: true, cancelable: true, button })
    Object.defineProperties(event, { pointerId: { value: 1 }, pointerType: { value: 'mouse' } })
    target.dispatchEvent(event)
    return event
}

function disclosure(id: string): HTMLButtonElement {
    return element.querySelector<HTMLButtonElement>('[data-history-id="' + id + '"] .record-disclosure, [data-vocabulary-id="' + id + '"] .record-disclosure')!
}
async function openSavedEntry(id: string): Promise<void> {
    await act(async () => { disclosure(id).click() })
    await click('Open in workspace')
}

describe('Saved entry restoration through the actual App', () => {
    it('retires a history open callback when switching to vocabulary in the same tick', async () => {
        props.history.list = vi.fn(async () => ({ items: [archived], truncated: false }))
        props.history.stats = vi.fn(async () => ({ count: 1, favoriteCount: 1 }))
        await render(); await click('History')
        await act(async () => { disclosure(archived.id).click() })
        const stale = retainedClick(button('Open in workspace'))
        await act(async () => { button('Vocabulary').click(); stale() })
        expect(element.querySelector('.vocabulary-panel')).toBeTruthy()
        expect(element.querySelector('.record-restore')).toBeNull()
        await click('Translate workspace')
        expect(source().value).toBe(initial.text)
        expect(result()?.textContent).toBe(initial.result)
        expect(saved).toHaveLength(0); expect(callbacks).toHaveLength(0)
    })

    it('keeps an identical archive scope, rejects changed content and opens each current result once', async () => {
        const favorite = vi.spyOn(props.history, 'setFavorite'), remove = vi.spyOn(props.history, 'remove')
        let stored = { ...archived, providerId: 'unavailable', resultTruncated: true }
        let notify!: () => void
        props.history.list = vi.fn(async () => ({ items: [structuredClone(stored)], truncated: false }))
        props.history.stats = vi.fn(async () => ({ count: 1, favoriteCount: 1 }))
        props.history.subscribe = callback => { notify = callback; return () => undefined }
        await render(); await click('History')
        await act(async () => { disclosure(archived.id).click() })
        const identical = retainedClick(button('Open in workspace'))
        await act(async () => { notify() })
        await act(async () => { identical(); identical() })
        expect(source().value).toBe(archived.text)
        expect(saved.filter(value => value.result === archived.result)).toHaveLength(1)
        await click('Back'); await click('History')
        await act(async () => { disclosure(archived.id).click() })
        const obsolete = retainedClick(button('Open in workspace'))
        stored = { ...stored, result: 'A newer full saved translation' }
        await act(async () => { notify() })
        await act(async () => { obsolete() })
        expect(element.querySelector('main')?.dataset.view).toBe('history')
        expect(saved.at(-1)?.text).toBe(initial.text)
        await click('Open in workspace')
        expect(document.activeElement).toBe(source())
        expect(result()?.textContent).toBe(stored.result)
        expect(element.querySelector('.record-restore')).toBeNull()
        expect(saved.at(-1)).toMatchObject({ text: archived.text, result: stored.result, providerId: 'unavailable', resultTruncated: true, outputRenderingFormat: 'text' })
        expect(saved.filter(value => value.result === stored.result)).toHaveLength(1)
        await click('Back')
        expect(source().value).toBe(initial.text); expect(result()?.textContent).toBe(initial.result)
        expect(callbacks).toHaveLength(0); expect(favorite).not.toHaveBeenCalled(); expect(remove).not.toHaveBeenCalled()
    })

    it('rejects a vocabulary open callback from a replaced row and directly restores the current word', async () => {
        const bank = vocabularyItem('bank'), lane = vocabularyItem('lane')
        props.vocabulary.list = vi.fn(async () => ({ items: [bank, lane], truncated: false }))
        props.vocabulary.count = vi.fn(async () => 2)
        const review = vi.spyOn(props.vocabulary, 'review'), collect = vi.spyOn(props.vocabulary, 'collect')
        await render(); await click('Vocabulary')
        await act(async () => { disclosure(bank.id).click() })
        const obsolete = retainedClick(button('Open in workspace'))
        await act(async () => { disclosure(lane.id).click(); obsolete() })
        expect(element.querySelector('main')?.dataset.view).toBe('vocabulary')
        expect(saved).toHaveLength(0)
        expect(element.querySelector('.record-details:not([hidden])')?.textContent).toContain(lane.description)
        await click('Open in workspace')
        expect(source().value).toBe(lane.term); expect(result()?.textContent).toBe(lane.description)
        expect(document.activeElement).toBe(source())
        expect(element.querySelector('.record-restore')).toBeNull()
        expect(saved.filter(value => value.text === lane.term)).toHaveLength(1)
        expect(callbacks).toHaveLength(0); expect(speechSignals).toHaveLength(0)
        expect(review).not.toHaveBeenCalled(); expect(collect).not.toHaveBeenCalled()
    })

    it('rejects a retained record open callback while directly receiving a handoff', async () => {
        props.history.list = vi.fn(async () => ({ items: [archived], truncated: false }))
        props.history.stats = vi.fn(async () => ({ count: 1, favoriteCount: 1 }))
        const response = deferred<unknown>(); consume.mockImplementation(() => response.promise)
        await render(); await click('History')
        await act(async () => { disclosure(archived.id).click() })
        const obsolete = retainedClick(button('Open in workspace'))
        await pending(incoming); await act(async () => { obsolete() })
        expect(consume).toHaveBeenCalledOnce(); expect(saved).toHaveLength(0)
        expect(element.querySelector('main')?.dataset.view).toBe('history')
        await act(async () => { response.resolve({ version: 1, type: 'workbench.session', consumed: true, payload: { schemaVersion: 2, draft: incoming.snapshot } }) })
        expect(source().value).toBe(incoming.snapshot.text); expect(callbacks).toHaveLength(0)
        await click('Back'); expect(source().value).toBe(initial.text)
    })
})

describe('Panel side-button navigation through the actual App', () => {
    it('restores the original task once, stops speech and keeps saving only the current window draft', async () => {
        const collect = vi.spyOn(props.vocabulary, 'collect'), review = vi.spyOn(props.vocabulary, 'review')
        await render()
        await click('Clear input')
        await fill('B task')
        await click('Translate')
        await act(async () => { callbacks[0]!.onCompleted({ text: 'B result' }) })
        await click('Listen')
        const nav = element.querySelector('.workbench-navigation')!
        let down!: MouseEvent, up!: MouseEvent, aux!: MouseEvent
        await act(async () => {
            down = side('pointerdown', result()!)
            up = side('pointerup', document.body)
            aux = side('auxclick', document.body)
        })
        // Panel edits update its one idle draft; Back returns directly to the original terminal task.
        expect(source().value).toBe(initial.text)
        expect([down.defaultPrevented, up.defaultPrevented, aux.defaultPrevented]).toEqual([true, true, true])
        expect(speechSignals[0]!.aborted).toBe(true)
        expect(document.activeElement).toBe(nav)
        await act(async () => { side('pointerdown', nav, 4); side('pointerup', nav, 4); side('auxclick', nav, 4) })
        expect(source().value).toBe('B task')
        expect(result()?.textContent).toBe('B result')
        expect(saved.at(-1)?.text).toBe('B task')
        expect(callbacks).toHaveLength(1)
        expect(collect).not.toHaveBeenCalled()
        expect(review).not.toHaveBeenCalled()
    })

    it('captures an unrendered streaming delta and restores stopped output on forward, without retrying', async () => {
        await render()
        await fill('B task')
        await click('Translate')
        const old = callbacks[0]!
        await act(async () => { old.onDelta('latest delta'); side('pointerdown', element.querySelector('.workbench-navigation')!); side('pointerup', document.body); side('auxclick', document.body) })
        expect(source().value).toBe(initial.text)
        expect(cancel).toHaveBeenCalledOnce()
        await act(async () => { side('pointerdown', result()!, 4); side('pointerup', document.body, 4); side('auxclick', document.body, 4) })
        expect(source().value).toBe('B task')
        expect(result()?.textContent).toBe('latest delta')
        expect(element.querySelector('main')?.dataset.status).toBe('cancelled')
        await act(async () => { old.onCompleted({ text: 'late wrong' }) })
        expect(result()?.textContent).toBe('latest delta')
        expect(saved.at(-1)).toMatchObject({ text: 'B task', result: 'latest delta', status: 'cancelled' })
        expect(callbacks).toHaveLength(1)
    })

    it('leaves editing controls, non-workspace areas and no-target presses untouched', async () => {
        await render()
        expect(side('pointerdown', result()!).defaultPrevented).toBe(false)
        await fill('B draft')
        expect(side('pointerdown', source()).defaultPrevented).toBe(false)
        expect(side('pointerdown', element.querySelector('button[role="combobox"]')!).defaultPrevented).toBe(false)
        expect(side('pointerdown', element.querySelector('.workspace-header')!).defaultPrevented).toBe(false)
        await click('History')
        expect(side('pointerdown', element.querySelector('main')!).defaultPrevented).toBe(false)
        await click('Translate workspace')
        expect(source().value).toBe('B draft')
        await act(async () => { side('pointerdown', element.querySelector('.workbench-navigation')!); side('pointerup', document.body); side('auxclick', document.body) })
        expect(source().value).toBe(initial.text)
        expect(callbacks).toHaveLength(0)
    })

    it('does not acquire a press during taking and clears an owned press when its workspace unmounts', async () => {
        const consumption = deferred<unknown>()
        consume.mockImplementation(() => consumption.promise)
        await render()
        await fill('B draft')
        await pending(incoming)
        expect(side('pointerdown', element.querySelector('.workbench-navigation')!).defaultPrevented).toBe(false)
        await act(async () => { consumption.resolve({ version: 1, type: 'workbench.session', consumed: true, payload: { schemaVersion: 2, draft: incoming.snapshot } }) })
        await act(async () => { expect(side('pointerdown', result()!).defaultPrevented).toBe(true) })
        await click('History')
        expect(side('pointerup', document.body).defaultPrevented).toBe(false)
        expect(side('auxclick', document.body).defaultPrevented).toBe(false)
        expect(consume).toHaveBeenCalledOnce()
    })
})

describe('workbench user task transitions', () => {
    it('keeps the live request, fragment and ongoing source speech through a visual settings refresh', async () => {
        await render()
        await click('Retry')
        await act(async () => { callbacks[0]!.onDelta('Live fragment') })
        await click('Listen to original')
        expect(speechSignals).toHaveLength(1)
        const signal = speechSignals[0]!
        const sourceNode = source(), resultNode = result(), originalText = sourceNode.value
        const cancellations = vi.spyOn(props.speech, 'cancel').mock.calls.length
        const updated = projectWorkbenchSettings({ ...TEST_SETTINGS, appearance: { ...TEST_SETTINGS.appearance, theme: 'light', language: 'en', fontSize: 'large', density: 'compact', accentColor: '#aa00ff' } })
        props.workbench.settings = vi.fn(async () => ({ ...updated, rendering: { markdown: false, wordHover: false, lookupAutomatically: false, readLookupAloud: false } }))
        await act(async () => { for (const listener of listeners) listener({ settings: { newValue: TEST_SETTINGS } }, 'local') })
        expect(document.documentElement.dataset.fontSize).toBe('large')
        expect(document.documentElement.dataset.density).toBe('compact')
        expect(result()).toBe(resultNode)
        expect(result()!.textContent).toBe('Live fragment')
        expect(source()).toBe(sourceNode)
        expect(source().value).toBe(originalText)
        expect(callbacks).toHaveLength(1)
        expect(cancel).not.toHaveBeenCalled()
        expect(signal.aborted).toBe(false)
        expect(vi.spyOn(props.speech, 'cancel')).toHaveBeenCalledTimes(cancellations)
        expect(speechSignals).toHaveLength(1)
        await act(async () => { callbacks[0]!.onDelta(' continues') })
        expect(result()!.textContent).toBe('Live fragment continues')
    })
    it('shows usable results with save warnings, clears late warnings on task changes, and restores the local cache', async () => {
        await render()
        await click('Retry')
        const old = callbacks[0]!
        await act(async () => { old.onCompleted({ text: 'Usable completed result', historyWarning: 'history-failed' }) })
        expect(element.querySelector('.history-save-warning[role="status"]')?.textContent).toContain('You can still copy the result.')
        expect(button('Copy').disabled).toBe(false)
        await act(async () => { vi.advanceTimersByTime(1000) })
        expect(saved.at(-1)).not.toHaveProperty('historyWarning')
        await click('Clear input')
        await act(async () => { old.onCompleted({ text: 'late', historyWarning: 'history-capacity' }) })
        expect(element.querySelector('.history-save-warning')).toBeNull()
        await click('Back')
        expect(element.querySelector('.history-save-warning')?.textContent).toContain('saving it to history failed')
        expect(callbacks).toHaveLength(1)
    })
    it('clears feedback and speech, focuses the input and restores the previous task without a request', async () => {
        await render()
        await click('Listen')
        await click('Clear input')
        expect(source().value).toBe('')
        expect(document.activeElement).toBe(source())
        expect(speechSignals[0]?.aborted).toBe(true)
        expect(result()).toBeNull()
        expect(button('Clear input').disabled).toBe(true)
        await click('Back')
        expect(source().value).toBe(initial.text)
        expect(result()?.textContent).toBe(initial.result)
        expect(document.activeElement).toBe(element.querySelector('.workbench-navigation'))
        expect(callbacks).toHaveLength(0)
        expect(saved.at(-1)).toMatchObject(initial)
    })

    it('does not clear composition text or take shortcuts from the text field', async () => {
        await render()
        await act(async () => { source().dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })) })
        await act(async () => { source().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
        expect(source().value).toBe(initial.text)
        await act(async () => { source().dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })) })
        await act(async () => { source().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
        expect(source().value).toBe('')
        const bracket = new KeyboardEvent('keydown', { key: '[', ctrlKey: true, bubbles: true, cancelable: true })
        await act(async () => { source().dispatchEvent(bracket) })
        expect(bracket.defaultPrevented).toBe(false)
        expect(source().value).toBe('')
    })

    it('keeps the bracket shortcuts at both ends of the steps, and leaves them to the browser without any', async () => {
        const bracket = async (key: string): Promise<boolean> => {
            const event = new KeyboardEvent('keydown', { key, metaKey: true, bubbles: true, cancelable: true })
            await act(async () => { button('Listen').dispatchEvent(event) })
            return event.defaultPrevented
        }
        await render()
        expect(await bracket('[')).toBe(false)
        await click('Clear input')
        // On macOS the browser would move the page in the tab with Cmd+[ and Cmd+].
        expect(await bracket(']')).toBe(true)
        expect(source().value).toBe('')
        expect(await bracket('[')).toBe(true)
        expect(source().value).toBe(initial.text)
        expect(await bracket('[')).toBe(true)
        expect(source().value).toBe(initial.text)
    })

    it.each([true, false])('ignores a previous task clipboard %s outcome after clearing', async (success) => {
        const clipboard = deferred<undefined>()
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: () => clipboard.promise } })
        await render()
        await click('Copy')
        await click('Clear input')
        await act(async () => { if (success) clipboard.resolve(undefined); else clipboard.reject(new Error('denied')) })
        expect(button('Copy').disabled).toBe(true)
        expect(element.textContent).not.toContain('Copied')
        expect(element.textContent).not.toContain('Copy was unavailable')
    })

    it('directly receives before clearing and preserves both received and original tasks for Back', async () => {
        await render(); await pending(incoming)
        expect(consume).toHaveBeenCalledOnce(); expect(source().value).toBe(incoming.snapshot.text)
        expect(element.querySelector('.handoff')).toBeNull()
        await click('Clear input'); expect(source().value).toBe('')
        await click('Back'); expect(source().value).toBe(incoming.snapshot.text)
        await click('Back'); expect(source().value).toBe(initial.text)
        expect(callbacks).toHaveLength(0); expect(consume).toHaveBeenCalledOnce()
    })

    it.each([
        ['another provider', { providerId: 'deleted', modelId: 'gone' }, true],
        ['another model', { providerId: 'p1', modelId: 'gone' }, true],
        ['the same model', { providerId: 'p1', modelId: 'gpt-4o-mini' }, false],
        ['no model', { providerId: undefined, modelId: undefined }, false],
    ] as const)('says so, without sending, when a page task asked for %s that was deleted', async (_name, target, replaced) => {
        const task: Handoff = { ...incoming, snapshot: { ...incoming.snapshot, ...target, result: '', status: 'idle' } }
        consume.mockResolvedValue({ version: 1, type: 'workbench.session', consumed: true, payload: { schemaVersion: 2, draft: task.snapshot } })
        await render(); await pending(task)
        expect(source().value).toBe(task.snapshot.text)
        const notice = 'The provider or model chosen for this task no longer exists.'
        if (replaced) expect(element.querySelector('[role=alert]')?.textContent).toContain(notice)
        else expect(element.textContent).not.toContain(notice)
        expect(callbacks).toHaveLength(0)
        await click('Translate')
        expect(callbacks).toHaveLength(1)
        expect(element.textContent).not.toContain(notice)
    })

    it('preserves the task and directly consumes a newer ID after an earlier consumption fails', async () => {
        const first = deferred<unknown>(), second = deferred<unknown>()
        consume.mockImplementationOnce(() => first.promise).mockImplementationOnce(() => second.promise)
        await render(); await pending(incoming)
        expect(button('Clear input').disabled).toBe(true); expect(source().disabled).toBe(true)
        const newer = { ...incoming, id: 'new-handoff', snapshot: { ...incoming.snapshot, text: 'Newer pending original' } }
        await pending(newer)
        await act(async () => { first.reject(new Error('Consume failed')) })
        expect(source().value).toBe(initial.text); expect(source().disabled).toBe(true)
        expect(consume).toHaveBeenCalledTimes(2)
        await act(async () => { second.resolve({ version: 1, type: 'workbench.session', consumed: true, payload: { schemaVersion: 2, draft: newer.snapshot } }) })
        expect(source().value).toBe(newer.snapshot.text); expect(source().disabled).toBe(false)
        expect(callbacks).toHaveLength(0)
        await click('Back'); expect(source().value).toBe(initial.text)
    })

    it('captures a stream received during successful consumption and stops its speech', async () => {
        const consumption = deferred<unknown>()
        consume.mockImplementation(() => consumption.promise)
        await render()
        await click('Retry')
        await click('Listen to original')
        await pending(incoming)
        await act(async () => { callbacks[0]!.onDelta('Latest partial'); consumption.resolve({ version: 1, type: 'workbench.session', consumed: true, payload: { schemaVersion: 2, draft: incoming.snapshot } }) })
        expect(source().value).toBe(incoming.snapshot.text)
        expect(speechSignals[0]?.aborted).toBe(true)
        expect(cancel).toHaveBeenCalledTimes(1)
        await click('Back')
        expect(result()?.textContent).toBe('Latest partial')
        expect(element.querySelector('main')?.dataset.status).toBe('cancelled')
        expect(callbacks).toHaveLength(1)
    })

    it('keeps the previous result while editing and displays only the editable original', async () => {
        await render()
        const renderer = result()?.firstElementChild
        await click('Listen')
        expect(element.querySelector('.comparison-toggle')).toBeNull()
        expect(element.querySelector('.original-text script')).toBeNull()
        expect(result()?.firstElementChild).toBe(renderer)
        expect(speechSignals[0]?.aborted).toBe(false)
        await fill('New original')
        expect(source().value).toBe('New original')
        expect(result()?.firstElementChild).toBe(renderer)
        expect(element.querySelector('.result-panel')?.textContent).toContain('Showing the previous result')
        expect(speechSignals[0]?.aborted).toBe(true)
        expect(callbacks).toHaveLength(0)
    })

    it('preserves a configuration failure when clearing task feedback', async () => {
        await render()
        settingsFailure = new Error('Settings unavailable')
        await act(async () => { for (const listener of listeners) listener({ settings: { newValue: {} } }, 'local') })
        expect(element.textContent).toContain('Could not read settings')
        await click('Clear input')
        expect(element.textContent).toContain('Could not read settings')
    })
})

describe('workbench Settings read ownership and initialization', () => {
    const notifySettings = async () => { await act(async () => { for (const listener of listeners) listener({ settings: { newValue: TEST_SETTINGS } }, 'local') }) }

    it.each([true, false])('ignores an old %s refresh after the latest successful configuration', async (success) => {
        const a = deferred<ReturnType<typeof projectWorkbenchSettings>>(), b = deferred<ReturnType<typeof projectWorkbenchSettings>>()
        props.workbench.settings = vi.fn().mockResolvedValueOnce(projectWorkbenchSettings(TEST_SETTINGS)).mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise)
        await render()
        await notifySettings()
        await notifySettings()
        await act(async () => { b.resolve({ ...projectWorkbenchSettings(TEST_SETTINGS), appearance: { theme: 'dark', language: 'en', fontSize: 'default', density: 'comfortable', accentColor: null } }) })
        await act(async () => { if (success) a.resolve(projectWorkbenchSettings(TEST_SETTINGS)); else a.reject(new Error('old settings failure')) })
        expect(document.documentElement.dataset.theme).toBe('dark')
        expect(element.querySelector('[role="alert"]')).toBeNull()
        expect(source().value).toBe(initial.text)
        expect(callbacks).toHaveLength(0)
    })

    it('initializes once with the latest configuration while the original session read waits', async () => {
        const sessionRead = deferred<WorkbenchSession>()
        const readSession = vi.fn(() => sessionRead.promise)
        props.workbench.session = readSession
        props.workbench.settings = vi.fn().mockResolvedValueOnce({ ...projectWorkbenchSettings(TEST_SETTINGS), appearance: { theme: 'light', language: 'en', fontSize: 'default', density: 'comfortable', accentColor: null } })
            .mockResolvedValueOnce({ ...projectWorkbenchSettings(TEST_SETTINGS), appearance: { theme: 'dark', language: 'en', fontSize: 'default', density: 'comfortable', accentColor: null }, translation: { autoTargets: { first: 'zh-Hans', second: 'en' }, sourceLanguage: 'en', targetLanguage: 'fr' } })
        await render()
        await notifySettings()
        expect(document.documentElement.dataset.theme).toBe('dark')
        expect(element.querySelector('textarea')).toBeNull()
        await act(async () => { sessionRead.resolve({ schemaVersion: 2 }) })
        expect(document.documentElement.dataset.theme).toBe('dark')
        expect(element.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="To"]')?.value).toBe('fr')
        expect(source().value).toBe('')
        expect(readSession).toHaveBeenCalledTimes(1)
        expect(callbacks).toHaveLength(0)
    })

    it('prepares the session even when initial Settings fail, then recovers ready on the latest successful notification', async () => {
        const readSession = vi.spyOn(props.workbench, 'session')
        props.workbench.settings = vi.fn().mockRejectedValueOnce(new Error('initial settings failure')).mockResolvedValueOnce(projectWorkbenchSettings(TEST_SETTINGS))
        await render()
        expect(readSession).toHaveBeenCalledTimes(1)
        expect(element.textContent).toContain('Could not read settings')
        expect(element.querySelector('textarea')).toBeNull()
        await notifySettings()
        expect(element.querySelector('[role="alert"]')).toBeNull()
        expect(source().value).toBe(initial.text)
        expect(result()?.textContent).toBe(initial.result)
        expect(readSession).toHaveBeenCalledTimes(1)
        expect(callbacks).toHaveLength(0)
    })

    it('waits for the latest pending or failed read rather than initializing with a superseded success', async () => {
        const sessionRead = deferred<WorkbenchSession>(), b = deferred<ReturnType<typeof projectWorkbenchSettings>>(), c = deferred<ReturnType<typeof projectWorkbenchSettings>>()
        const readSession = vi.fn(() => sessionRead.promise)
        props.workbench.session = readSession
        props.workbench.settings = vi.fn().mockResolvedValueOnce(projectWorkbenchSettings(TEST_SETTINGS)).mockReturnValueOnce(b.promise).mockReturnValueOnce(c.promise)
        await render()
        await notifySettings()
        await act(async () => { sessionRead.resolve(data) })
        expect(element.querySelector('textarea')).toBeNull()
        expect(saved).toHaveLength(0)
        await act(async () => { b.reject(new Error('latest settings failed')) })
        expect(element.querySelector('textarea')).toBeNull()
        await notifySettings()
        await act(async () => { c.resolve({ ...projectWorkbenchSettings(TEST_SETTINGS), appearance: { theme: 'dark', language: 'en', fontSize: 'default', density: 'comfortable', accentColor: null } }) })
        expect(source().value).toBe(initial.text)
        expect(document.documentElement.dataset.theme).toBe('dark')
        expect(element.querySelector('[role="alert"]')).toBeNull()
        expect(button('Back').disabled).toBe(true)
        await act(async () => { await vi.advanceTimersByTimeAsync(300) })
        expect(saved).toHaveLength(1)
        expect(readSession).toHaveBeenCalledTimes(1)
        expect(callbacks).toHaveLength(0)
    })

    it('keeps the latest failure and current workspace when an older successful read arrives', async () => {
        const a = deferred<ReturnType<typeof projectWorkbenchSettings>>(), b = deferred<ReturnType<typeof projectWorkbenchSettings>>()
        props.workbench.settings = vi.fn().mockResolvedValueOnce(projectWorkbenchSettings(TEST_SETTINGS)).mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise)
        await render()
        await notifySettings()
        await notifySettings()
        await act(async () => { b.reject(new Error('current failure')); a.resolve({ ...projectWorkbenchSettings(TEST_SETTINGS), appearance: { theme: 'dark', language: 'en', fontSize: 'default', density: 'comfortable', accentColor: null } }) })
        expect(element.textContent).toContain('Could not read settings')
        expect(document.documentElement.dataset.theme).not.toBe('dark')
        expect(source().value).toBe(initial.text)
        expect(result()?.textContent).toBe(initial.result)
        expect(consume).not.toHaveBeenCalled()
        await pending(incoming)
        expect(source().value).toBe(incoming.snapshot.text)
        await click('Back'); expect(source().value).toBe(initial.text)
    })

    it.each(['missing-window-id', 'window-rejected', 'session-rejected'])('does not clear the bootstrap %s failure on Settings recovery or retry bootstrap automatically', async (failure) => {
        const identify = vi.fn<() => Promise<{ id?: number }>>(async () => ({ id: 1 }))
        if (failure === 'missing-window-id') identify.mockResolvedValue({})
        if (failure === 'window-rejected') identify.mockRejectedValue(new Error('Window unavailable'))
        const readSession = vi.fn(async () => data)
        if (failure === 'session-rejected') readSession.mockRejectedValue(new Error('Session unavailable'))
        vi.stubGlobal('chrome', {
            windows: { getCurrent: identify },
            storage: { onChanged: { addListener: (listener: StorageListener) => listeners.add(listener), removeListener: (listener: StorageListener) => listeners.delete(listener) } },
        })
        props.workbench.session = readSession
        props.workbench.settings = vi.fn().mockRejectedValueOnce(new Error('Settings unavailable')).mockResolvedValue(projectWorkbenchSettings(TEST_SETTINGS))
        await render()
        expect(element.querySelectorAll('[role="alert"]')).toHaveLength(2)
        const bootstrap = Array.from(element.querySelectorAll('[role="alert"]')).find((node) => !node.textContent?.includes('Could not read settings'))?.textContent
        expect(bootstrap).toBeTruthy()
        await notifySettings()
        expect(element.querySelectorAll('[role="alert"]')).toHaveLength(1)
        expect(element.querySelector('[role="alert"]')?.textContent).toBe(bootstrap)
        expect(element.querySelector('textarea')).toBeNull()
        expect(identify).toHaveBeenCalledTimes(1)
        expect(readSession).toHaveBeenCalledTimes(failure === 'session-rejected' ? 1 : 0)
        expect(callbacks).toHaveLength(0)
    })

    it.each([true, false])('rejects an old source session %s and does not save its form to the new client during bootstrap', async (success) => {
        const old = deferred<WorkbenchSession>(), fresh = deferred<ReturnType<typeof projectWorkbenchSettings>>()
        props.workbench.session = vi.fn(() => old.promise)
        await render()
        const currentSession = vi.fn(async () => ({ schemaVersion: 2 as const, draft: { ...initial, text: 'New source original', result: 'New source result' } }))
        const currentSave = vi.fn<(id: number, snapshot: WorkbenchSnapshot) => Promise<void>>(async () => undefined)
        props = { ...props, workbench: { ...props.workbench, settings: vi.fn(() => fresh.promise), session: currentSession, save: currentSave } }
        await render()
        await act(async () => { await vi.advanceTimersByTimeAsync(500); if (success) old.resolve(data); else old.reject(new Error('old source session failed')) })
        expect(element.querySelector('textarea')).toBeNull()
        expect(element.querySelector('[role="alert"]')).toBeNull()
        expect(currentSave).not.toHaveBeenCalled()
        await act(async () => { fresh.resolve({ ...projectWorkbenchSettings(TEST_SETTINGS), appearance: { theme: 'dark', language: 'en', fontSize: 'default', density: 'comfortable', accentColor: null } }); await vi.advanceTimersByTimeAsync(300) })
        expect(source().value).toBe('New source original')
        expect(result()?.textContent).toBe('New source result')
        await act(async () => { await vi.advanceTimersByTimeAsync(300) })
        expect(currentSave).toHaveBeenCalledTimes(1)
        expect(currentSave.mock.calls[0]?.[1]).toMatchObject({ text: 'New source original', result: 'New source result' })
        expect(currentSession).toHaveBeenCalledTimes(1)
        expect(listeners.size).toBe(1)
    })

    it.each([true, false])('ignores the old StrictMode settings %s without duplicating initialization', async (success) => {
        const old = deferred<ReturnType<typeof projectWorkbenchSettings>>(), current = deferred<ReturnType<typeof projectWorkbenchSettings>>()
        props.workbench.settings = vi.fn().mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise)
        const readSession = vi.spyOn(props.workbench, 'session')
        await render(true)
        await act(async () => { current.resolve({ ...projectWorkbenchSettings(TEST_SETTINGS), appearance: { theme: 'dark', language: 'en', fontSize: 'default', density: 'comfortable', accentColor: null } }); if (success) old.resolve(projectWorkbenchSettings(TEST_SETTINGS)); else old.reject(new Error('old cleanup failure')) })
        expect(document.documentElement.dataset.theme).toBe('dark')
        expect(element.querySelector('[role="alert"]')).toBeNull()
        expect(source().value).toBe(initial.text)
        expect(readSession).toHaveBeenCalledTimes(1)
        await act(async () => { await vi.advanceTimersByTimeAsync(300) })
        expect(saved).toHaveLength(1)
    })

    it.each([true, false])('ignores an old window identification %s after replacing the actual workbench client', async (success) => {
        const oldWindow = deferred<{ id?: number }>()
        const identify = vi.fn().mockReturnValueOnce(oldWindow.promise).mockResolvedValueOnce({ id: 2 })
        vi.stubGlobal('chrome', { windows: { getCurrent: identify }, storage: { onChanged: { addListener: (listener: StorageListener) => listeners.add(listener), removeListener: (listener: StorageListener) => listeners.delete(listener) } } })
        const oldSession = vi.spyOn(props.workbench, 'session')
        await render()
        const currentSession = vi.fn(async () => ({ schemaVersion: 2 as const, draft: { ...initial, text: 'Current window original' } }))
        props = { ...props, workbench: { ...props.workbench, session: currentSession } }
        await render()
        await act(async () => { if (success) oldWindow.resolve({ id: 1 }); else oldWindow.reject(new Error('old Window failed')) })
        expect(source().value).toBe('Current window original')
        expect(element.querySelector('[role="alert"]')).toBeNull()
        expect(oldSession).not.toHaveBeenCalled()
        expect(currentSession).toHaveBeenCalledExactlyOnceWith(2)
        expect(identify).toHaveBeenCalledTimes(2)
    })

    it.each([true, false])('keeps the new consumption busy when an old client consume %s settles', async (success) => {
        type ConsumedSession = Awaited<ReturnType<AppProps['workbench']['consume']>>
        const old = deferred<ConsumedSession>(), fresh = deferred<ConsumedSession>()
        props.workbench.consume = vi.fn(() => old.promise)
        await render()
        await pending(incoming)
        const currentConsume = vi.fn(() => fresh.promise)
        props = { ...props, workbench: { ...props.workbench, session: vi.fn(async () => ({ schemaVersion: 2 as const, draft: { ...initial, text: 'New source original' } })), consume: currentConsume } }
        await render()
        const newer = { ...incoming, id: 'new-source-pending', snapshot: { ...incoming.snapshot, text: 'New source pending original' } }
        await pending(newer)
        await act(async () => { if (success) old.resolve({ version: 1, type: 'workbench.session', consumed: true, payload: { schemaVersion: 2, draft: incoming.snapshot } }); else old.reject(new Error('old consume failed')) })
        expect(source().value).toBe('New source original')
        expect(source().disabled).toBe(true)
        expect(currentConsume).toHaveBeenCalledExactlyOnceWith(1, newer.id)
        expect(element.querySelector('[role="alert"]')).toBeNull()
        await act(async () => { fresh.resolve({ version: 1, type: 'workbench.session', consumed: true, payload: { schemaVersion: 2, draft: newer.snapshot } }) })
        expect(source().value).toBe(newer.snapshot.text)
        expect(source().disabled).toBe(false)
        expect(currentConsume).toHaveBeenCalledExactlyOnceWith(1, newer.id)
        expect(callbacks).toHaveLength(0)
    })

    it.each([true, false])('keeps the newer pending ID during session preparation with empty workspace %s', async (empty) => {
        const readSession = deferred<WorkbenchSession>()
        props.workbench.session = vi.fn(() => readSession.promise)
        const newer = { ...incoming, id: 'newer-pending', snapshot: { ...incoming.snapshot, text: 'Newest pending original' } }
        consume.mockResolvedValue({ version: 1, type: 'workbench.session', consumed: true, payload: { schemaVersion: 2, draft: newer.snapshot } })
        await render()
        await pending(newer)
        expect(consume).not.toHaveBeenCalled()
        await act(async () => { readSession.resolve({ schemaVersion: 2, ...(empty ? {} : { draft: initial }), pending: incoming }) })
        expect(consume).toHaveBeenCalledExactlyOnceWith({ version: 1, type: 'workbench.handoff.consume', windowId: 1, id: newer.id })
        expect(source().value).toBe(newer.snapshot.text)
        expect(element.querySelector('.handoff')).toBeNull()
        expect(callbacks).toHaveLength(0)
    })

    it('reconciles the current form after a pending read without creating a new request or navigation branch', async () => {
        const read = deferred<ReturnType<typeof projectWorkbenchSettings>>()
        props.workbench.settings = vi.fn().mockResolvedValueOnce(projectWorkbenchSettings(TEST_SETTINGS)).mockReturnValueOnce(read.promise)
        await render()
        await notifySettings()
        await fill('Edited while the configuration was loading')
        const next = projectWorkbenchSettings({ ...TEST_SETTINGS, defaultProviderId: 'p2', providers: [{ ...TEST_SETTINGS.providers[0]!, id: 'p2' }] })
        await act(async () => { read.resolve(next) })
        expect(source().value).toBe('Edited while the configuration was loading')
        expect(element.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="Provider"]')?.value).toBe('p2')
        expect(callbacks).toHaveLength(0)
        await click('Back')
        expect(source().value).toBe(initial.text)
        expect(result()?.textContent).toBe(initial.result)
    })

    it('keeps a live stream, its original input, pending ID and moved focus through Settings failure and recovery', async () => {
        props.workbench.settings = vi.fn().mockResolvedValueOnce(projectWorkbenchSettings(TEST_SETTINGS)).mockRejectedValueOnce(new Error('Settings failed'))
            .mockResolvedValueOnce({ ...projectWorkbenchSettings(TEST_SETTINGS), appearance: { theme: 'dark', language: 'en', fontSize: 'default', density: 'comfortable', accentColor: null } })
        await render()
        await click('Retry')
        await act(async () => { callbacks[0]!.onDelta('Live current output') })
        button('Settings').focus()
        await notifySettings()
        expect(element.textContent).toContain('Could not read settings')
        expect(result()?.textContent).toBe('Live current output')
        await notifySettings()
        expect(element.querySelector('[role="alert"]')).toBeNull()
        expect(document.activeElement).toBe(button('Settings'))
        expect(source().value).toBe(initial.text)
        expect(callbacks).toHaveLength(1)
        expect(cancel).not.toHaveBeenCalled()
        await act(async () => { callbacks[0]!.onDelta(' continues') })
        await act(async () => { await vi.advanceTimersByTimeAsync(100) })
        expect(result()?.textContent).toBe('Live current output continues')
        await pending(incoming)
        expect(source().value).toBe(incoming.snapshot.text)
        await click('Back'); expect(result()?.textContent).toBe('Live current output continues')
    })

    it('clears only the configuration error while the current task failure stays visible', async () => {
        props.workbench.settings = vi.fn().mockResolvedValueOnce(projectWorkbenchSettings(TEST_SETTINGS)).mockRejectedValueOnce(new Error('Settings failed')).mockResolvedValueOnce(projectWorkbenchSettings(TEST_SETTINGS))
        await render()
        await click('Retry')
        await act(async () => { callbacks[0]!.onFailed({ code: 'NETWORK_FAILED', message: 'Task failed.', retryable: true }) })
        await notifySettings()
        expect(element.querySelectorAll('[role="alert"]')).toHaveLength(2)
        await notifySettings()
        expect(element.querySelectorAll('[role="alert"]')).toHaveLength(1)
        expect(element.querySelector('[data-code="NETWORK_FAILED"]')).not.toBeNull()
        expect(callbacks).toHaveLength(1)
    })
})


describe('Panel result format provenance', () => {
    it.each(['inherit', 'text', 'markdown'] as const)('restores %s independently of a deleted action and current form defaults', async format => {
        vi.useRealTimers()
        data = { schemaVersion: 2, draft: { ...initial, actionId: 'deleted-custom', providerId: 'deleted-provider', modelId: 'deleted-model', result: '**Saved**\n<script>literal</script>', outputRenderingFormat: format } }
        await render()
        expect(element.querySelector('.result-format')?.textContent).toBe(format === 'inherit' ? 'Result format: Follow global (Plain text)' : format === 'text' ? 'Result format: Plain text' : 'Result format: Markdown')
        expect(source().value).toBe(initial.text)
        expect(callbacks).toHaveLength(0)
        const body = result()
        const next = { ...projectWorkbenchSettings(TEST_SETTINGS), rendering: { markdown: true, wordHover: false, lookupAutomatically: false, readLookupAloud: false }, appearance: { ...TEST_SETTINGS.appearance, theme: 'light' as const, language: 'en' as const } }
        props.workbench.settings = vi.fn(async () => next)
        await act(async () => { for (const listener of listeners) listener({ settings: { newValue: TEST_SETTINGS } }, 'local') })
        expect(result()).toBe(body)
        expect(element.querySelector('.result-format')?.textContent).toBe(format === 'inherit' ? 'Result format: Follow global (Markdown)' : format === 'text' ? 'Result format: Plain text' : 'Result format: Markdown')
        if (format === 'text') expect(result()?.textContent).toBe('**Saved**\n<script>literal</script>')
        else {
            await vi.waitFor(async () => {
                await act(async () => { await Promise.resolve() })
                expect(result()?.querySelector('strong')?.textContent).toBe('Saved')
            })
        }
        expect(element.querySelector('script')).toBeNull()
        await click('Clear input')
        await click('Back')
        expect(saved.at(-1)).toMatchObject({ actionId: 'deleted-custom', providerId: 'deleted-provider', modelId: 'deleted-model', outputRenderingFormat: format, result: '**Saved**\n<script>literal</script>' })
        expect(callbacks).toHaveLength(0)
    })
    it.each(['inherit', 'text', 'markdown'] as const)('keeps live %s source, Copy feedback, speech and pending handoff through global changes', async format => {
        vi.useRealTimers()
        const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
        const writeText = vi.fn(async () => undefined)
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
        try {
            await render()
            await click('Retry')
            const active = callbacks[0]!
            await act(async () => {
                active.onResolved?.({ language: { targetLanguage: 'zh-Hans', sourceKind: 'unknown' as const }, providerId: 'p1', modelId: 'gpt-4o-mini', actionId: 'translate', outputRenderingFormat: format, effectivePreferences: { reasoning: { mode: 'provider-default' } }, warnings: [] })
                active.onDelta('**Live** fragment')
            })
            await click('Copy')
            const copy = button('Copied')
            await click('Listen to original')
            const signal = speechSignals[0]!
            copy.focus()
            const body = result(), original = source()
            const next = { ...projectWorkbenchSettings(TEST_SETTINGS), rendering: { markdown: true, wordHover: false, lookupAutomatically: false, readLookupAloud: false }, appearance: { ...TEST_SETTINGS.appearance, theme: 'light' as const, language: 'en' as const } }
            props.workbench.settings = vi.fn(async () => next)
            await act(async () => { for (const listener of listeners) listener({ settings: { newValue: TEST_SETTINGS } }, 'local') })
            expect(button('Copied')).toBe(copy)
            expect(document.activeElement).toBe(copy)
            expect(result()).toBe(body)
            expect(source()).toBe(original)
            expect(signal.aborted).toBe(false)
            expect(callbacks).toHaveLength(1)
            expect(cancel).not.toHaveBeenCalled()
            expect(consume).not.toHaveBeenCalled()
            expect(writeText).toHaveBeenCalledExactlyOnceWith('**Live** fragment')
            expect(element.querySelector('.result-format')?.textContent).toBe(format === 'inherit' ? 'Result format: Follow global (Markdown)' : format === 'text' ? 'Result format: Plain text' : 'Result format: Markdown')
            await act(async () => { active.onDelta(' continues') })
            vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldClearNativeTimers: true })
            await click('Stop')
            await act(async () => { await vi.advanceTimersByTimeAsync(300) })
            expect(saved.at(-1)).toMatchObject({ outputRenderingFormat: format, result: '**Live** fragment continues', status: 'cancelled' })
            await pending(incoming)
            expect(source().value).toBe(incoming.snapshot.text)
            await click('Back')
            expect(result()?.textContent).toContain('Live')
            expect(callbacks).toHaveLength(1)
        } finally {
            if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard)
            else Reflect.deleteProperty(navigator, 'clipboard')
        }
    })
    it('opens a vocabulary description as inherited even when Translate has an explicit format', async () => {
        props.vocabulary.list = async () => ({ items: [{ schemaVersion: 1, id: 'word', dedupeKey: 'a'.repeat(64), term: 'bank', description: '**Word** meaning', sourceLanguage: 'en', targetLanguage: 'ja', createdAt: 1, updatedAt: 1, reviewCount: 0 }], truncated: false })
        props.vocabulary.count = async () => 1
        data = { schemaVersion: 2 }
        await render()
        await click('Vocabulary')
        await click('Show details for bank')
        await click('Open in workspace')
        expect(element.querySelector('.result-format')?.textContent).toBe('Result format: Follow global (Plain text)')
        expect(saved.at(-1)).toMatchObject({ text: 'bank', result: '**Word** meaning', outputRenderingFormat: 'inherit', status: 'completed' })
        expect(callbacks).toHaveLength(0)
        await click('Retry')
        await act(async () => {
            callbacks[0]!.onResolved?.({ language: { targetLanguage: 'zh-Hans', sourceKind: 'unknown' as const }, providerId: 'p1', modelId: 'gpt-4o-mini', actionId: 'translate', outputRenderingFormat: 'text', effectivePreferences: { reasoning: { mode: 'provider-default' } }, warnings: [] })
            callbacks[0]!.onCompleted({ text: 'Explicit retry output' })
        })
        await act(async () => { vi.advanceTimersByTime(300) })
        expect(element.querySelector('.result-format')?.textContent).toBe('Result format: Plain text')
        expect(saved.at(-1)).toMatchObject({ text: 'bank', result: 'Explicit retry output', outputRenderingFormat: 'text' })
        expect(callbacks).toHaveLength(1)
    })
})
