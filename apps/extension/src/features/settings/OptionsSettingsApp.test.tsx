import { readPageControlChoices, readPageControlOptions } from '../../test-utils/page-controls'
import { choosePageControl } from '../../test-utils/page-controls'
import { defaultActions, DEFAULT_SETTINGS, SettingsConflictError, type Settings, type Theme } from '@limid/contracts'
import { act, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App, type AppProps } from '../../../entrypoints/options/App'
import { RequestError } from '../../platform/chrome/runtime/request-error'
import type { TranslationStreamHandlers } from '../../platform/chrome/runtime/translation-port-client'
import { backupHistory, backupVocabulary, memoryBackupSnapshots } from '../../test-utils/backup'
import { TEST_CATALOG, TEST_PACKAGED_CATALOG, TEST_SETTINGS } from '../../test-utils/fakes'
import { changeNativeOptionsChoice, chooseGeneralGroup, isVisibleOptionsNode, nativeOptionsControl } from '../../test-utils/options-navigation'

function deferred<T>() {
    let resolve!: (value: T) => void
    let reject!: (reason: unknown) => void
    const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
    return { promise, resolve, reject }
}
const original = (): Settings => ({ ...structuredClone(TEST_SETTINGS), appearance: { theme: 'light', language: 'en', fontSize: 'default', density: 'comfortable', accentColor: null } })
const latest = (): Settings => ({ ...original(), revision: 1, appearance: { theme: 'dark', language: 'en', fontSize: 'default', density: 'comfortable', accentColor: null } })
let root: Root
let element: HTMLDivElement
let props: AppProps
let listeners: Set<() => void>
let mounted: boolean

beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    listeners = new Set()
    mounted = true
    const source = { history: [backupHistory(0)], vocabulary: [backupVocabulary(0)] }
    props = {
        settings: {
            load: vi.fn(async () => original()),
            save: vi.fn(async (next: Settings) => ({ ...next, revision: next.revision + 1 })),
            reset: vi.fn(async () => structuredClone(DEFAULT_SETTINGS)),
            subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
        },
        catalog: { load: async () => undefined, save: async () => undefined, clear: async () => undefined },
        packagedCatalog: TEST_PACKAGED_CATALOG,
        modelsClient: { discover: vi.fn(async () => ({ modelIds: [], truncated: false })) },
        connectionTest: { test: vi.fn(() => ({ requestId: 'probe', cancel: vi.fn() })), dispose: vi.fn() },
        history: { list: async () => ({ items: [], truncated: false }), stats: async () => ({ count: 1, favoriteCount: 0 }), count: async () => 1, setFavorite: vi.fn(), remove: vi.fn(), clear: vi.fn(), subscribe: () => () => undefined },
        vocabulary: { lookup: async () => undefined, collect: vi.fn(), sample: async () => [], generationWords: async () => [], review: async () => undefined, forget: vi.fn(), list: async () => ({ items: [], truncated: false }), count: async () => 1, clear: vi.fn(), subscribe: () => () => undefined },
        backup: { ...memoryBackupSnapshots(source), importHistory: vi.fn(async () => ({ added: 1, updated: 0, skipped: 0, overflow: 0, pruned: 0 })), importVocabulary: vi.fn(async () => ({ added: 1, updated: 0, skipped: 0, overflow: 0 })) },
        backupOptions: { now: () => new Date(0), appVersion: '0.1.0', download: vi.fn() },
        speech: { available: false, voices: async () => [], cancel: vi.fn(), speak: vi.fn() },
        createId: () => 'created-id', uiLanguage: 'en',
    }
    element = document.createElement('div')
    document.body.append(element)
    root = createRoot(element)
})
afterEach(async () => {
    if (mounted) await act(async () => { root.unmount() })
    element.remove()
    vi.restoreAllMocks()
})
const render = async (strict = false) => { await act(async () => { root.render(strict ? <StrictMode><App {...props} /></StrictMode> : <App {...props} />) }) }
function button(text: string): HTMLButtonElement {
    const found = Array.from(element.querySelectorAll('button')).find((node) => isVisibleOptionsNode(node) && (node.getAttribute('aria-label') ?? node.textContent?.trim()) === text)
    if (!found) throw new Error('Missing button: ' + text)
    return found
}
const group = (key: Parameters<typeof chooseGeneralGroup>[1]) => chooseGeneralGroup(element, key)
const click = async (text: string) => {
    const page = ['Reset all settings', 'Reset now'].includes(text) ? 'reset' : ['Import', 'Import now'].includes(text) ? 'data' : undefined
    if (page && element.querySelector<HTMLButtonElement>(`[data-settings-destination="${page}"]`)?.disabled === false) await group(page)
    await act(async () => { button(text).click() })
}
const changed = async () => { await act(async () => { for (const listener of listeners) listener() }) }
const alerts = () => Array.from(element.querySelectorAll('[role="alert"]')).filter(isVisibleOptionsNode).map((node) => node.textContent).join(' | ')
const theme = () => document.documentElement.dataset.theme ?? 'system'
const chooseTheme = async (value = 'dark') => {
    await group('appearance')
    await act(async () => { element.querySelector<HTMLInputElement>('input[name="theme"][value="' + value + '"]')!.click() })
}

describe('actual Options catalog operation ownership', () => {
    const catalogJson = { zhipuai: { models: { 'glm-5.3': { id: 'glm-5.3', reasoning: true, reasoning_options: [{ type: 'effort', values: ['low', 'high', 'max'] }], temperature: true, modalities: { output: ['text'] }, limit: { output: 131072 } } } } }
    function holdCatalog() {
        const held = deferred<Response>()
        const fetch = vi.fn<typeof globalThis.fetch>(() => held.promise)
        props.catalogOptions = { fetch, now: () => new Date('2026-12-08T00:00:00Z') }
        props.catalog = { load: vi.fn(async () => TEST_CATALOG), save: vi.fn<AppProps['catalog']['save']>(async value => value), clear: vi.fn(async () => undefined) }
        return { held, fetch }
    }
    it.each(['leave', 'return', 'save'] as const)('never saves a late download after %s', async boundary => {
        const { held, fetch } = holdCatalog()
        await render()
        if (boundary === 'save') await act(async () => {
            const name = element.querySelector<HTMLInputElement>('[data-settings-item-name]')!
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(name, 'Saved during catalog download')
            name.dispatchEvent(new Event('input', { bubbles: true }))
        })
        await click('Refresh')
        expect(fetch).toHaveBeenCalledTimes(1)
        if (boundary === 'save') await click('Save changes')
        else {
            await click('Actions')
            if (boundary === 'return') await click('Providers')
        }
        // Deliberately ignores AbortSignal: ownership must protect the write independently.
        await act(async () => { held.resolve(Response.json(catalogJson)) })
        expect(vi.spyOn(props.catalog, 'save')).not.toHaveBeenCalled()
        expect(element.querySelector('.catalog-section [role="status"]')).toBeNull()
        expect(element.querySelector('.catalog-section [role="alert"]')).toBeNull()
        if (boundary === 'save') {
            expect(vi.spyOn(props.settings, 'save').mock.calls[0]?.[0].providers[0]?.name).toBe('Saved during catalog download')
            expect(element.querySelector('.save-state')?.textContent).toBe('Saved')
        }
    })

    it('updates the Providers visit before abort, rejects the old DOM entry, and rereads once on same-tick return', async () => {
        const { held, fetch } = holdCatalog()
        await render()
        const oldRefresh = button('Refresh')
        await click('Refresh')
        const signal = fetch.mock.calls[0]![1]!.signal!
        signal.addEventListener('abort', () => oldRefresh.click(), { once: true })
        await act(async () => { button('Actions').click(); button('Providers').click() })
        expect(signal.aborted).toBe(true)
        expect(fetch).toHaveBeenCalledTimes(1)
        expect(vi.spyOn(props.catalog, 'load')).toHaveBeenCalledTimes(2)
        expect(button('Refresh').disabled).toBe(false)
        await act(async () => { held.reject(new Error('late cancelled download')) })
        expect(vi.spyOn(props.catalog, 'save')).not.toHaveBeenCalled()
        expect(element.querySelector('.catalog-section [role="alert"]')).toBeNull()
        expect(element.querySelector('.catalog-section [role="status"]')).toBeNull()
    })

    it.each(['save', 'reload'] as const)('retires synchronously when a Settings %s lease starts, while retaining draft and failure feedback', async kind => {
        const { held, fetch } = holdCatalog(), mutation = deferred<Settings>()
        props.settings.save = vi.fn(() => mutation.promise)
        props.settings.load = vi.fn().mockResolvedValueOnce(original()).mockReturnValueOnce(mutation.promise)
        await render()
        await click('Refresh')
        const signal = fetch.mock.calls[0]![1]!.signal!
        // Make a legal dirty draft before reserving the lease.
        await act(async () => {
            const name = element.querySelector<HTMLInputElement>('[data-settings-item-name]')!
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(name, 'Retained draft')
            name.dispatchEvent(new Event('input', { bubbles: true }))
        })
        if (kind === 'reload') await changed()
        const next = button(kind === 'save' ? 'Save changes' : 'Discard edits & load latest')
        await act(async () => { next.click() })
        expect(signal.aborted).toBe(true)
        expect(button('Actions').disabled).toBe(true)
        await act(async () => { held.resolve(Response.json(catalogJson)); mutation.reject(new Error('current settings operation failed')) })
        expect(vi.spyOn(props.catalog, 'save')).not.toHaveBeenCalled()
        expect(alerts()).toContain(kind === 'save' ? 'Could not save settings' : 'Could not reload settings')
        if (kind === 'save') expect(element.querySelector<HTMLInputElement>('[data-settings-item-name]')?.value).toBe('Retained draft')
    })

    it.each([true, false])('a Settings notification %s outcome retires the download through adopt or failRead', async success => {
        const { held, fetch } = holdCatalog(), read = deferred<Settings>()
        props.settings.load = vi.fn().mockResolvedValueOnce(original()).mockReturnValueOnce(read.promise)
        await render()
        await click('Refresh')
        await changed()
        const signal = fetch.mock.calls[0]![1]!.signal!
        expect(signal.aborted).toBe(false)
        await act(async () => { if (success) read.resolve(latest()); else read.reject(new Error('current settings read failed')) })
        expect(signal.aborted).toBe(true)
        await act(async () => { held.resolve(Response.json(catalogJson)) })
        expect(vi.spyOn(props.catalog, 'save')).not.toHaveBeenCalled()
        if (success) expect(alerts()).toBe('')
        else expect(alerts()).toContain('Could not load settings')
        expect(element.querySelector('.catalog-section [role="status"]')).toBeNull()
    })

    it('replacing the Settings source aborts the old intention without reinitializing the global catalog', async () => {
        const { held, fetch } = holdCatalog()
        await render()
        await click('Refresh')
        props = { ...props, settings: { ...props.settings, load: vi.fn(async () => latest()) } }
        await render()
        expect(fetch.mock.calls[0]![1]!.signal!.aborted).toBe(true)
        expect(vi.spyOn(props.catalog, 'load')).toHaveBeenCalledTimes(1)
        await act(async () => { held.resolve(Response.json(catalogJson)) })
        expect(vi.spyOn(props.catalog, 'save')).not.toHaveBeenCalled()
        expect(element.querySelector('.catalog-section [role="status"]')).toBeNull()
    })

    it('keeps a global catalog refresh through Provider selection, draft edits and pure locale rendering', async () => {
        const { held, fetch } = holdCatalog()
        const settings = original()
        settings.appearance.language = 'auto'
        settings.providers.push({ ...structuredClone(settings.providers[0]!), id: 'second', name: 'Second provider' })
        props.settings.load = vi.fn(async () => settings)
        props.catalog.save = vi.fn(async () => TEST_CATALOG)
        await render()
        await click('Refresh')
        await act(async () => {
            choosePageControl(element.querySelector<HTMLButtonElement>('[data-settings-panel="providers"] [data-settings-item-picker]')!, 'second')
        })
        await act(async () => {
            const name = element.querySelector<HTMLInputElement>('[data-settings-item-name]')!
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(name, 'Edited second provider')
            name.dispatchEvent(new Event('input', { bubbles: true }))
        })
        props = { ...props, uiLanguage: 'zh-CN' }
        await render()
        expect(fetch.mock.calls[0]![1]!.signal!.aborted).toBe(false)
        await act(async () => { held.resolve(Response.json(catalogJson)) })
        expect(vi.spyOn(props.catalog, 'save')).toHaveBeenCalledTimes(1)
        expect(vi.spyOn(props.catalog, 'load')).toHaveBeenCalledTimes(1)
        expect(fetch).toHaveBeenCalledTimes(1)
        expect(element.querySelector('.catalog-section [role="status"]')?.textContent).toBe('目录已更新。')
        expect(element.querySelector<HTMLInputElement>('[data-settings-item-name]')?.value).toBe('Edited second provider')
    })

    it('catalog return reads do not invalidate an independent Settings read already in progress', async () => {
        const { fetch } = holdCatalog(), read = deferred<Settings>()
        props.settings.load = vi.fn().mockResolvedValueOnce(original()).mockReturnValueOnce(read.promise)
        await render()
        await changed()
        await click('Actions')
        await click('Providers')
        expect(vi.spyOn(props.catalog, 'load')).toHaveBeenCalledTimes(2)
        await act(async () => { read.resolve(latest()) })
        expect(theme()).toBe('dark')
        expect(vi.spyOn(props.settings, 'load')).toHaveBeenCalledTimes(2)
        expect(fetch).not.toHaveBeenCalled()
    })

    it('changing only the catalog client does not restart the independent Settings subscription / read', async () => {
        holdCatalog()
        await render()
        props = { ...props, catalog: { load: vi.fn(async () => undefined), save: vi.fn(), clear: vi.fn() } }
        await render()
        expect(vi.spyOn(props.settings, 'load')).toHaveBeenCalledTimes(1)
        expect(listeners.size).toBe(1)
        expect(vi.spyOn(props.catalog, 'load')).toHaveBeenCalledTimes(1)
        expect(element.querySelector('[data-catalog-state]')?.textContent).toBe('Remote: not fetched')
    })

    it('a later initial Settings adoption does not erase the independent catalog read failure', async () => {
        holdCatalog()
        const settings = deferred<Settings>()
        props.settings.load = vi.fn(() => settings.promise)
        props.catalog.load = vi.fn().mockRejectedValue(new RequestError({ code: 'UNKNOWN', message: 'Cache read failed', reason: 'invalid-response', retryable: true }))
        await render()
        await act(async () => { settings.resolve(original()) })
        expect(element.querySelector('.catalog-section [role="alert"]')?.textContent).toBe('The extension returned an unexpected response.')
        expect(button('Refresh').disabled).toBe(false)
        expect(element.querySelector('[data-catalog-state]')?.textContent).toBe('Remote: not fetched')
        expect(vi.spyOn(props.catalog, 'load')).toHaveBeenCalledTimes(1)
    })
})

describe('provider destination in the current Options App', () => {
    it('subscribes only after the initial Settings read, then targets Vocabulary with its draft intact', async () => {
        const held = deferred<Settings>()
        const subscribe = vi.fn<AppProps['providersNavigation'] & object>()
        let show!: (destination: 'providers' | 'vocabulary') => 'selected' | 'busy'
        subscribe.mockImplementation(next => { show = next; return () => undefined })
        props.providersNavigation = subscribe
        props.settings.load = vi.fn(() => held.promise)
        const scroll = vi.fn()
        vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(scroll)
        await render(true)
        expect(subscribe).not.toHaveBeenCalled()
        await act(async () => held.resolve(original()))
        expect(subscribe).toHaveBeenCalledOnce()
        await chooseTheme()
        await act(async () => { expect(show('vocabulary')).toBe('selected') })
        const heading = element.querySelector<HTMLElement>('[data-settings-heading="vocabulary"]')!
        expect(heading.closest('[hidden]')).toBeNull()
        expect(document.activeElement).toBe(heading)
        expect(scroll).toHaveBeenCalledWith({ block: 'start' })
        await group('appearance')
        expect(element.querySelector<HTMLInputElement>('input[name="theme"][value="dark"]')?.checked).toBe(true)
        await act(async () => { expect(show('vocabulary')).toBe('selected') })
        expect(document.activeElement).toBe(heading)
        expect(vi.spyOn(props.settings, 'load')).toHaveBeenCalledTimes(2)
        expect(vi.spyOn(props.settings, 'save')).not.toHaveBeenCalled()
    })

    it('opens Data at its heading with the draft intact', async () => {
        let show!: (destination: 'data') => 'selected' | 'busy'
        props.providersNavigation = next => { show = next; return () => undefined }
        await render(); await chooseTheme()
        await act(async () => { expect(show('data')).toBe('selected') })
        const heading = element.querySelector<HTMLElement>('[data-settings-heading="data"]')!
        expect(heading.closest('[hidden]')).toBeNull()
        expect(document.activeElement).toBe(heading)
        await group('appearance')
        expect(element.querySelector<HTMLInputElement>('input[name="theme"][value="dark"]')?.checked).toBe(true)
        await act(async () => { expect(show('data')).toBe('selected') })
        expect(document.activeElement).toBe(heading)
    })

    it('rejects Vocabulary navigation during Save without replaying it or changing its destination', async () => {
        const held = deferred<Settings>()
        let show!: (destination: 'providers' | 'vocabulary') => 'selected' | 'busy'
        props.providersNavigation = next => { show = next; return () => undefined }
        props.settings.save = vi.fn(() => held.promise)
        await render(); await chooseTheme()
        await act(async () => { button('Save changes').click(); expect(show('vocabulary')).toBe('busy') })
        expect(element.querySelector('[data-settings-heading="vocabulary"]')).toBeNull()
        await act(async () => held.resolve(latest()))
        expect(element.querySelector('[data-settings-heading="vocabulary"]')).toBeNull()
        await act(async () => { expect(show('vocabulary')).toBe('selected') })
        expect(document.activeElement).toBe(element.querySelector('[data-settings-heading="vocabulary"]'))
    })

    it('preserves the shared draft and focuses only a control lost when leaving its group', async () => {
        let show!: (destination: 'providers' | 'vocabulary') => 'selected' | 'busy'
        const stop = vi.fn()
        props.providersNavigation = next => { show = next; return stop }
        await render()
        const name = element.querySelector<HTMLInputElement>('[data-settings-item-name]')!
        await act(async () => {
            name.focus()
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(name, 'A retained provider draft')
            name.dispatchEvent(new Event('input', { bubbles: true }))
            expect(show('providers')).toBe('selected')
        })
        expect(document.activeElement).toBe(name)
        expect(name.value).toBe('A retained provider draft')
        await chooseTheme()
        await act(async () => {
            element.querySelector<HTMLInputElement>('input[name="theme"][value="dark"]')!.focus()
            expect(show('providers')).toBe('selected')
        })
        expect(document.activeElement).toBe(element.querySelector('[data-settings-heading="providers"]'))
        expect(element.querySelector<HTMLInputElement>('[data-settings-item-name]')?.value).toBe('A retained provider draft')
        await group('appearance')
        expect(element.querySelector<HTMLInputElement>('input[name="theme"][value="dark"]')?.checked).toBe(true)
        await act(async () => { expect(show('providers')).toBe('selected') })
        expect(document.activeElement).toBe(button('Appearance'))
        expect(vi.spyOn(props.settings, 'save')).not.toHaveBeenCalled()
        expect(vi.spyOn(props.settings, 'load')).toHaveBeenCalledTimes(1)
        expect(vi.spyOn(props.connectionTest, 'test')).not.toHaveBeenCalled()
        expect(stop).not.toHaveBeenCalled()
    })

    it('synchronously rejects a route during Save and requires an explicit retry after it completes', async () => {
        const held = deferred<Settings>()
        let show!: (destination: 'providers' | 'vocabulary') => 'selected' | 'busy'
        props.providersNavigation = next => { show = next; return () => undefined }
        props.settings.save = vi.fn(() => held.promise)
        await render()
        await chooseTheme()
        await act(async () => {
            button('Save changes').click()
            expect(show('providers')).toBe('busy')
            expect(show('providers')).toBe('busy')
        })
        expect(element.querySelector('[data-settings-heading="appearance"]')).not.toBeNull()
        expect(element.querySelector('[data-settings-heading="providers"]')).toBeNull()
        await act(async () => { held.resolve(latest()) })
        expect(element.querySelector('[data-settings-heading="appearance"]')).not.toBeNull()
        await act(async () => { expect(show('providers')).toBe('selected') })
        expect(element.querySelector('[data-settings-heading="providers"]')).not.toBeNull()
        expect(vi.spyOn(props.settings, 'save')).toHaveBeenCalledTimes(1)
    })

    it('cleans subscriptions through StrictMode, replacement and unmount', async () => {
        const oldStop = vi.fn(), newStop = vi.fn()
        const subscribe = vi.fn(() => oldStop)
        props.providersNavigation = subscribe
        await render(true)
        expect(subscribe).toHaveBeenCalledTimes(1)
        expect(oldStop).not.toHaveBeenCalled()
        props.providersNavigation = vi.fn(() => newStop)
        await render(true)
        expect(oldStop).toHaveBeenCalledTimes(1)
        await act(async () => { root.render(<></>) })
        expect(newStop).toHaveBeenCalledTimes(1)
    })
})
async function chooseFile(settings: unknown = latest(), mixed = false): Promise<void> {
    await group('data')
    const file = new File([JSON.stringify({ format: 'limid-backup', formatVersion: 2, exportedAt: new Date(0).toISOString(), appVersion: '0.1.0', includesApiKeys: true,
        settings, ...(mixed ? { history: [backupHistory(0)], vocabulary: [backupVocabulary(0)] } : {}) })], 'current.json')
    await act(async () => {
        const input = element.querySelector<HTMLInputElement>('input[type="file"]')!
        input.closest('.file-picker')?.querySelector('button')?.click()
        Object.defineProperty(input, 'files', { configurable: true, value: [file] })
        input.dispatchEvent(new Event('change', { bubbles: true }))
    })
}
async function choosePreference(label: string, value: string): Promise<void> {
    await group(label === 'Card theme' ? 'sites' : 'appearance')
    const node = nativeOptionsControl(element, label)!
    await act(async () => {
        changeNativeOptionsChoice(node, value)
    })
}
const themeColor = () => element.querySelector('.appearance-color-value')!.textContent
const choosePreset = async (id: string) => { await act(async () => { element.querySelector<HTMLInputElement>(`input[name="theme-preset"][value="${id}"]`)!.click() }) }
const visual = () => ({ fontSize: document.documentElement.dataset.fontSize, density: document.documentElement.dataset.density, custom: document.documentElement.dataset.accent })

function restoreDraft(customCount: number, builtins = defaultActions().slice(0, 4)): Settings {
    return { ...original(), actions: [...builtins, ...Array.from({ length: customCount }, (_, id) => ({ id: `custom-${id}`, name: `Custom ${id}`, kind: 'custom' as const, userTemplate: '{{text}}', outputRenderingFormat: 'inherit' as const, overrides: [] }))] }
}
const actionPicker = () => element.querySelector<HTMLButtonElement>('[data-settings-panel="actions"] [data-settings-item-picker]')!
const actionLabels = () => readPageControlOptions(actionPicker())

describe('saved look before the settings arrive', () => {
    const look = { theme: 'dark', language: 'zh-CN', fontSize: 'large', density: 'compact', accentColor: '#aa00ff' } as const
    const page = () => { const { lang, dataset } = document.documentElement; return { lang, theme: dataset.theme, fontSize: dataset.fontSize, density: dataset.density, accent: dataset.accent } }
    const saved = (value?: typeof look) => props.savedAppearance = { read: vi.fn(() => value), write: vi.fn() }

    it('opens in the saved look, then follows the settings and replaces an outdated copy', async () => {
        const held = deferred<Settings>()
        props.settings.load = vi.fn(() => held.promise)
        const copy = saved(look)
        await render()
        expect(page()).toEqual({ lang: 'zh-CN', theme: 'dark', fontSize: 'large', density: 'compact', accent: 'custom' })
        expect(element.querySelector('.save-state')?.textContent).toBe('正在加载设置…')
        expect(copy.write).not.toHaveBeenCalled()
        await act(async () => { held.resolve(original()) })
        expect(page()).toEqual({ lang: 'en', theme: 'light', fontSize: 'default', density: 'comfortable', accent: undefined })
        expect(copy.write).toHaveBeenCalledExactlyOnceWith(original().appearance)
    })

    it('keeps the saved language when the settings cannot be read', async () => {
        props.settings.load = vi.fn(async () => { throw new Error('unreadable') })
        const copy = saved(look)
        await render()
        expect(page()).toMatchObject({ lang: 'zh-CN', theme: 'dark' })
        expect(alerts()).toMatch(/[\u4e00-\u9fff]/)
        expect(copy.write).not.toHaveBeenCalled()
    })

    it('updates the copy on save and never from a preview', async () => {
        const copy = saved()
        await render()
        copy.write.mockClear()
        await chooseTheme('dark')
        expect(theme()).toBe('dark')
        expect(copy.write).not.toHaveBeenCalled()
        await click('Save changes')
        expect(copy.write).toHaveBeenCalledExactlyOnceWith({ ...original().appearance, theme: 'dark' })
    })

    it('updates the copy after a reset', async () => {
        const copy = saved()
        await render()
        copy.write.mockClear()
        await click('Reset all settings'); await click('Reset now')
        expect(copy.write).toHaveBeenCalledExactlyOnceWith(DEFAULT_SETTINGS.appearance)
    })
})

describe('edits undone by hand', () => {
    const state = () => element.querySelector<HTMLElement>('.save-state')!.dataset.state
    const type = async (selector: string, value: string) => { await act(async () => {
        const input = element.querySelector<HTMLInputElement>(selector)!
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
        input.dispatchEvent(new Event('input', { bubbles: true }))
    }) }
    const saveDisabled = () => button('Save changes').disabled

    it('goes back to saved once a choice, a typed value or an added provider is put back', async () => {
        await render()
        const name = original().providers[0]!.name
        await type('[data-settings-item-name]', name + '!')
        expect([state(), saveDisabled()]).toEqual(['unsaved', false])
        await type('[data-settings-item-name]', name)
        expect([state(), saveDisabled()]).toEqual(['saved', true])
        await type('.preferences-rows input[step="0.1"]', '0.5'); expect(state()).toBe('unsaved')
        await type('.preferences-rows input[step="0.1"]', ''); expect(state()).toBe('saved')
        await click('Add provider'); expect(state()).toBe('unsaved')
        await click('Delete provider'); expect(state()).toBe('saved')
        const before = theme()
        await chooseTheme('dark'); expect(state()).toBe('unsaved')
        await chooseTheme(before); expect([state(), saveDisabled(), theme()]).toEqual(['saved', true, before])
        expect(vi.spyOn(props.settings, 'load')).toHaveBeenCalledTimes(1)
        expect(vi.spyOn(props.settings, 'save')).not.toHaveBeenCalled()
    })

    it('compares with what was saved last, not with what the page first loaded', async () => {
        await render()
        const before = theme()
        await chooseTheme('dark'); await click('Save changes')
        expect(state()).toBe('saved')
        await chooseTheme(before); expect(state()).toBe('unsaved')
        await chooseTheme('dark'); expect(state()).toBe('saved')
    })

    it('loads the newer settings from another page once the draft holds nothing of its own', async () => {
        const newer: Settings = { ...original(), revision: 1, appearance: { ...original().appearance, fontSize: 'large' } }
        props.settings.load = vi.fn().mockResolvedValueOnce(original()).mockResolvedValue(newer)
        await render()
        const before = theme()
        await chooseTheme('dark'); await changed()
        expect(element.textContent).toContain('Settings changed in another page')
        expect(document.documentElement.dataset.fontSize).toBe('default')
        await chooseTheme(before)
        expect(vi.spyOn(props.settings, 'load')).toHaveBeenCalledTimes(2)
        expect(document.documentElement.dataset.fontSize).toBe('large')
        expect(element.textContent).not.toContain('Settings changed in another page')
        expect(state()).toBe('saved')
    })

    it('keeps an edit made while that load is running, together with the external-change choice', async () => {
        const newer = deferred<Settings>()
        props.settings.load = vi.fn().mockResolvedValueOnce(original()).mockReturnValueOnce(newer.promise)
        await render()
        const before = theme()
        await chooseTheme('dark'); await changed(); await chooseTheme(before)
        await chooseTheme('dark')
        await act(async () => { newer.resolve({ ...original(), revision: 1 }) })
        expect([state(), theme()]).toEqual(['unsaved', 'dark'])
        expect(button('Discard edits & load latest').disabled).toBe(false)
    })
})

describe('effective save status', () => {
    it('keeps loading, read failure and saving ahead of unsaved, and retains a failed draft', async () => {
        const loading = deferred<Settings>(), saving = deferred<Settings>(), save = props.settings.save.bind(props.settings)
        props.settings.load = vi.fn().mockReturnValueOnce(loading.promise).mockResolvedValue(original())
        props.settings.save = vi.fn(() => saving.promise)
        const status = () => element.querySelector<HTMLElement>('.save-state')!
        await render(); expect(status().dataset.state).toBe('loading')
        await act(async () => { loading.reject(new Error('initial read failed')) })
        expect(status().dataset.state).toBe('failed')
        await click('Reload'); expect(status().dataset.state).toBe('saved')
        await chooseTheme('dark'); expect(status().dataset.state).toBe('unsaved')
        await click('Save changes'); expect(status().dataset.state).toBe('saving')
        await act(async () => { saving.reject(new Error('save failed')) })
        expect(status().dataset.state).toBe('unsaved')
        expect(status().textContent).toBe('Unsaved changes')
        expect(theme()).toBe('dark'); expect(alerts()).toContain('Could not save settings')
        props.settings.save = save
        await click('Save changes'); expect(status().dataset.state).toBe('saved')
    })
})

describe('actual Options immutable localized built-in names', () => {
    const selectAction = async (name: string) => {
        const picker = actionPicker()
        const option = readPageControlChoices(picker).find(item => item.label === name)
        if (!option) throw new Error('Missing action: ' + name)
        await act(async () => { choosePageControl(picker, option.value) })
    }
    const nameField = () => element.querySelector<HTMLInputElement>('[data-settings-panel="actions"] [data-settings-item-name]')!

    it('has no built-in name edit path, while the other action fields still save', async () => {
        await render(); await click('Actions')
        for (const action of defaultActions()) {
            await selectAction(action.name)
            expect(nameField().disabled).toBe(true)
            expect(nameField().readOnly).toBe(false)
            expect(nameField().value).toBe(action.name)
            expect(actionPicker().textContent).toBe(action.name)
            await act(async () => {
                Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(nameField(), 'Attempted rename')
                nameField().dispatchEvent(new Event('input', { bubbles: true }))
            })
            expect(button('Save changes').disabled).toBe(true)
        }
        await act(async () => { element.querySelector<HTMLInputElement>('[aria-labelledby="action-format-heading"] input[value="text"]')!.click() })
        await click('Save changes')
        expect(vi.spyOn(props.settings, 'save').mock.calls[0]![0].actions).toEqual(defaultActions().map(action => action.id === 'make-sentences' ? { ...action, outputRenderingFormat: 'text' } : action))
        expect(vi.spyOn(props.connectionTest, 'test')).not.toHaveBeenCalled()
    })

    it('previews every name and sorting aria in Chinese, saving only the language draft', async () => {
        const before = original()
        before.actions.push({ id: 'constructor', name: 'Translate', kind: 'custom', outputRenderingFormat: 'inherit', userTemplate: '{{text}}', overrides: [] })
        props.settings.load = vi.fn(async () => before)
        await render(); await choosePreference('Interface language', 'zh-CN'); await click('动作')
        await click('调整动作顺序')
        const chinese = ['翻译', '润色', '总结', '分析', '趣味短文', '逐词造句']
        expect(actionLabels()).toEqual([...chinese, 'Translate'])
        for (const name of chinese) {
            await selectAction(name)
            expect(nameField().value).toBe(name)
            expect(nameField().disabled).toBe(true)
            expect(actionPicker().textContent).toBe(name)
            expect(element.querySelector(`[aria-label="将 ${name} 上移"]`)).not.toBeNull()
            expect(element.querySelector('[data-settings-panel="actions"]')?.textContent).toContain(`内置的 ${name} 指令`)
            expect(element.querySelector('[data-settings-panel="actions"]')?.textContent).toContain('内置动作名称跟随界面语言。')
        }
        await selectAction('Translate')
        expect(nameField().value).toBe('Translate')
        expect(nameField().disabled).toBe(false)
        expect(vi.spyOn(props.settings, 'save')).not.toHaveBeenCalled()
        await click('保存更改')
        const saved = vi.spyOn(props.settings, 'save').mock.calls[0]![0]
        expect(saved.actions).toEqual(before.actions)
        expect(saved.appearance.language).toBe('zh-CN')
        expect(vi.spyOn(props.connectionTest, 'test')).not.toHaveBeenCalled()
        expect(vi.spyOn(props.speech, 'speak')).not.toHaveBeenCalled()
    })

    it('still edits a custom name that equals a canonical built-in name', async () => {
        await render(); await click('Actions'); await click('Add action')
        expect(nameField().disabled).toBe(false)
        await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(nameField(), 'Big Bang'); nameField().dispatchEvent(new Event('input', { bubbles: true })) })
        await click('Save changes')
        const saved = vi.spyOn(props.settings, 'save').mock.calls[0]![0]
        expect(saved.actions.slice(0, 6)).toEqual(defaultActions())
        expect(saved.actions[6]).toMatchObject({ id: 'created-id', kind: 'custom', name: 'Big Bang' })
    })

    it('rejects a mixed backup with a renamed built-in before any Settings or database import', async () => {
        await render()
        const bad = original()
        bad.actions[0]!.name = '翻译'
        await chooseFile(bad, true)
        expect(alerts()).not.toBe('')
        expect(vi.spyOn(props.settings, 'save')).not.toHaveBeenCalled()
        expect(vi.spyOn(props.backup, 'importHistory')).not.toHaveBeenCalled()
        expect(vi.spyOn(props.backup, 'importVocabulary')).not.toHaveBeenCalled()
        expect(vi.spyOn(props.connectionTest, 'test')).not.toHaveBeenCalled()
    })
})
describe('actual Options whole-group action recovery', () => {
    it('does no change when every built-in exists', async () => {
        await render(); await click('Actions')
        expect(button('Restore missing built-ins').disabled).toBe(true)
        expect(button('Save changes').disabled).toBe(true)
        expect(vi.spyOn(props.settings, 'save')).not.toHaveBeenCalled()
    })
    it('appends both missing actions exactly at 100 and persists only through Save', async () => {
        const before = restoreDraft(94)
        props.settings.load = vi.fn(async () => before)
        await render(); await click('Actions'); await click('Restore missing built-ins')
        expect(readPageControlOptions(actionPicker())).toHaveLength(100)
        expect(vi.spyOn(props.settings, 'save')).not.toHaveBeenCalled()
        await click('Save changes')
        const saved = vi.spyOn(props.settings, 'save').mock.calls[0]![0]
        expect(saved.actions.slice(0, 98)).toEqual(before.actions)
        expect(saved.actions.slice(98)).toEqual(defaultActions().slice(4))
        expect(before.actions).toHaveLength(98)
    })
    it.each([{ custom: 95, builtins: defaultActions().slice(0, 4), needed: 1 }, { custom: 98, builtins: defaultActions().slice(0, 1), needed: 4 }])('keeps a full legal draft unchanged and reports $needed slots', async ({ custom, builtins, needed }) => {
        const before = restoreDraft(custom, builtins)
        props.settings.load = vi.fn(async () => before)
        await render(); await click('Actions')
        expect(button('Restore missing built-ins').disabled).toBe(true)
        expect(element.textContent).toContain(`Free ${needed} action slots`)
        await click('Restore missing built-ins')
        expect(readPageControlOptions(actionPicker())).toHaveLength(99)
        expect(button('Save changes').disabled).toBe(true)
        expect(vi.spyOn(props.settings, 'save')).not.toHaveBeenCalled()
        expect(before.actions).toHaveLength(99)
    })
    it('rechecks the synchronous latest draft when another action uses the last slot before rendering', async () => {
        props.settings.load = vi.fn(async () => restoreDraft(94))
        await render(); await click('Actions')
        const add = button('Add action'), restore = button('Restore missing built-ins')
        await act(async () => { add.click(); restore.click() })
        expect(readPageControlOptions(actionPicker())).toHaveLength(99)
        expect(button('Restore missing built-ins').disabled).toBe(true)
        await click('Save changes')
        const saved = vi.spyOn(props.settings, 'save').mock.calls[0]![0]
        expect(saved.actions).toHaveLength(99)
        expect(saved.actions.some(item => item.id === 'big-bang')).toBe(false)
    })
    it('blocks an enabled retained restore handler once Save owns the same synchronous turn', async () => {
        const initial = restoreDraft(94), gate = deferred<Settings>()
        props.settings.load = vi.fn(async () => initial)
        props.settings.save = vi.fn(() => gate.promise)
        await render(); await chooseTheme('dark'); await click('Actions')
        const restore = button('Restore missing built-ins')
        await act(async () => { button('Save changes').click(); restore.click() })
        expect(vi.spyOn(props.settings, 'save').mock.calls[0]?.[0].actions).toHaveLength(98)
        expect(vi.spyOn(props.settings, 'save')).toHaveBeenCalledTimes(1)
        await act(async () => gate.resolve({ ...vi.spyOn(props.settings, 'save').mock.calls[0]![0], revision: 1 }))
        expect(readPageControlOptions(actionPicker())).toHaveLength(98)
    })
    it('keeps the entire recovered draft on a Save conflict', async () => {
        const gate = deferred<Settings>()
        props.settings.load = vi.fn(async () => restoreDraft(94))
        props.settings.save = vi.fn(() => gate.promise)
        await render(); await click('Actions'); await click('Restore missing built-ins'); await click('Save changes')
        await act(async () => gate.reject(new SettingsConflictError()))
        expect(readPageControlOptions(actionPicker())).toHaveLength(100)
        expect(button('Save changes').disabled).toBe(false)
        expect(alerts()).not.toBe('')
    })
})

const withSiteTheme = (value: Theme = 'light'): Settings => ({ ...original(), sites: { ...original().sites, overrides: [{ pattern: 'example.com', theme: value, sourceLanguage: 'en', targetLanguage: 'ja', inputControls: false, autoOpen: false }, { pattern: 'other.example', theme: 'system' }] } })
async function chooseSiteTheme(value: string): Promise<void> { await choosePreference('Card theme', value) }
const siteThemeField = () => element.querySelector<HTMLButtonElement>('[aria-label="Card theme"]')
const siteTheme = () => siteThemeField()?.dataset.value

describe('actual Options draft and per-site themes', () => {
    it('takes all four site choices without changing the page theme, preserves sibling fields and saves deliberate omission only through the original Save', async () => {
        const initial = withSiteTheme()
        props.settings.load = vi.fn(async () => initial)
        await render()
        await group('sites')
        for (const value of ['dark', 'light', 'system', '']) {
            const field = siteThemeField()!
            await act(async () => { field.focus() })
            await chooseSiteTheme(value)
            expect(siteTheme()).toBe(value)
            expect(theme()).toBe('light')
            expect(document.activeElement).toBe(field)
            expect(vi.spyOn(props.settings, 'save')).not.toHaveBeenCalled()
        }
        await choosePreference('Text size', 'large')
        await click('Save changes')
        const saved = vi.spyOn(props.settings, 'save').mock.calls[0]![0]
        const expected = structuredClone(initial.sites)
        delete expected.overrides[0]!.theme
        expect(saved.sites).toEqual(expected)
        expect(saved.sites.overrides[0]).not.toHaveProperty('theme')
        expect(saved.appearance).toEqual({ ...initial.appearance, fontSize: 'large' })
        expect(button('Save changes').disabled).toBe(true)
        expect(vi.spyOn(props.connectionTest, 'test')).not.toHaveBeenCalled()
    })
    it.each(['transport', 'conflict'] as const)('retains the site theme draft and focus after a %s failure and replaces it only after successful Reload', async kind => {
        const next = { ...withSiteTheme('system'), revision: 8, appearance: { ...original().appearance, theme: 'dark' as const } }
        props.settings.load = vi.fn().mockResolvedValueOnce(withSiteTheme('light')).mockRejectedValueOnce(new Error('reload failed')).mockResolvedValue(next)
        props.settings.save = vi.fn(async () => { throw kind === 'conflict' ? new SettingsConflictError() : new Error('synthetic save failure') })
        await render()
        await chooseSiteTheme('dark')
        await changed()
        const saveButton = button('Save changes')
        await act(async () => { saveButton.focus(); saveButton.click() })
        expect(alerts()).toContain('Could not save settings')
        expect(siteTheme()).toBe('dark')
        expect(document.activeElement).toBe(saveButton)
        expect(vi.spyOn(props.settings, 'load')).toHaveBeenCalledTimes(1)
        await click('Discard edits & load latest')
        expect(siteTheme()).toBe('dark')
        expect(alerts()).toContain('Could not reload settings')
        await click('Discard edits & load latest')
        expect(siteTheme()).toBe('system')
        expect(theme()).toBe('dark')
        expect(button('Save changes').disabled).toBe(true)
        expect(vi.spyOn(props.connectionTest, 'test')).not.toHaveBeenCalled()
    })
    it('uses the same synchronous mutation owner to stop a same-tick site edit', async () => {
        const gate = deferred<Settings>()
        props.settings.load = vi.fn(async () => withSiteTheme())
        props.settings.save = vi.fn(() => gate.promise)
        await render()
        await chooseSiteTheme('dark')
        await act(async () => {
            button('Save changes').click()
            choosePageControl(siteThemeField()!, 'light')
        })
        expect(siteTheme()).toBe('dark')
        expect(siteThemeField()!.matches(':disabled')).toBe(true)
        const saved = vi.spyOn(props.settings, 'save').mock.calls[0]![0]
        expect(saved.sites.overrides[0]?.theme).toBe('dark')
        await act(async () => { gate.resolve({ ...saved, revision: saved.revision + 1 }) })
        expect(siteTheme()).toBe('dark')
        expect(vi.spyOn(props.settings, 'save')).toHaveBeenCalledTimes(1)
        expect(vi.spyOn(props.connectionTest, 'test')).not.toHaveBeenCalled()
    })
    it('adopts site themes from successful Reset and Settings Import', async () => {
        props.settings.load = vi.fn(async () => withSiteTheme('dark'))
        await render()
        await group('sites')
        expect(siteTheme()).toBe('dark')
        await click('Reset all settings')
        await click('Reset now')
        await group('sites')
        expect(siteThemeField()).toBeNull()
        const imported = { ...withSiteTheme('light'), appearance: { ...appearanceForImport() } }
        await chooseFile(imported, true)
        await click('Import')
        await click('Import now')
        await group('sites')
        expect(siteTheme()).toBe('light')
        expect(theme()).toBe('dark')
        expect(vi.spyOn(props.settings, 'save').mock.calls[0]![0].sites).toEqual(imported.sites)
        expect(vi.spyOn(props.connectionTest, 'test')).not.toHaveBeenCalled()
    })
    it('rejects a backup with an invalid theme before any import writes or summary', async () => {
        props.settings.load = vi.fn(async () => withSiteTheme('dark'))
        await render()
        await chooseFile({ ...withSiteTheme(), sites: { ...withSiteTheme().sites, overrides: [{ pattern: 'example.com', theme: 'inherit' }] } }, true)
        expect(element.querySelector('[data-backup-summary]')).toBeNull()
        expect(vi.spyOn(props.settings, 'save')).not.toHaveBeenCalled()
        expect(vi.spyOn(props.backup, 'importHistory')).not.toHaveBeenCalled()
        expect(vi.spyOn(props.backup, 'importVocabulary')).not.toHaveBeenCalled()
        await group('sites')
        expect(siteTheme()).toBe('dark')
        expect(vi.spyOn(props.connectionTest, 'test')).not.toHaveBeenCalled()
    })
    it('discards stale reads and takes the site theme of a new source owner', async () => {
        const old = deferred<Settings>()
        props.settings.load = vi.fn().mockResolvedValueOnce(withSiteTheme('light')).mockReturnValueOnce(old.promise)
        await render()
        await group('sites')
        await changed()
        await chooseSiteTheme('dark')
        await act(async () => { old.resolve(withSiteTheme('system')) })
        expect(siteTheme()).toBe('dark')
        props = { ...props, settings: { ...props.settings, load: vi.fn(async () => withSiteTheme('system')) } }
        await render()
        await group('sites')
        expect(siteTheme()).toBe('system')
        expect(button('Save changes').disabled).toBe(true)
    })
})

const appearanceForImport = () => ({ ...original().appearance, theme: 'dark' as const, fontSize: 'large' as const, density: 'compact' as const, accentColor: '#aa00ff' })

describe('real General appearance preview and Settings owner', () => {
    it('previews all three controls, preserves focus and saves the complete draft only on Save', async () => {
        await render()
        await group('appearance')
        expect(element.querySelector<HTMLInputElement>('[aria-label="Color code"]')!.value).toBe('#2563EB')
        expect(themeColor()).toBe('Default')
        expect(element.querySelector<HTMLInputElement>('input[name="theme-preset"][value="default"]')!.checked).toBe(true)
        const size = element.querySelector<HTMLButtonElement>('[aria-label="Text size"]')!
        size.focus()
        await choosePreference('Text size', 'large')
        await choosePreference('Interface density', 'compact')
        await choosePreference('Color code', '#ABCDEF')
        expect(document.activeElement).toBe(size)
        expect(visual()).toEqual({ fontSize: 'large', density: 'compact', custom: 'custom' })
        expect(themeColor()).toBe('#ABCDEF')
        expect(vi.spyOn(props.settings, 'save')).not.toHaveBeenCalled()
        await click('Save changes')
        expect(vi.spyOn(props.settings, 'save')).toHaveBeenCalledTimes(1)
        expect(vi.spyOn(props.settings, 'save').mock.calls[0]![0].appearance).toEqual({ ...original().appearance, fontSize: 'large', density: 'compact', accentColor: '#abcdef' })
        expect(button('Save changes').disabled).toBe(true)
        expect(vi.spyOn(props.connectionTest, 'test')).not.toHaveBeenCalled()
    })
    it('keeps a dirty preview through a late read and failed Save, then Discard adopts the real saved values', async () => {
        const old = deferred<Settings>()
        const saved: Settings = { ...original(), revision: 7, appearance: { ...original().appearance, density: 'compact', accentColor: '#0000ff' } }
        props.settings.load = vi.fn().mockResolvedValueOnce(original()).mockReturnValueOnce(old.promise).mockResolvedValue(saved)
        props.settings.save = vi.fn().mockRejectedValue(new Error('synthetic save failure'))
        await render()
        await group('appearance')
        await changed()
        await choosePreference('Text size', 'large')
        await choosePreference('Interface density', 'compact')
        await choosePreference('Color code', '#ffff00')
        await act(async () => { old.reject(new Error('obsolete read failure')) })
        await click('Save changes')
        expect(visual()).toEqual({ fontSize: 'large', density: 'compact', custom: 'custom' })
        expect(alerts()).toContain('Could not save settings')
        expect(alerts()).not.toContain('Could not load settings')
        expect(themeColor()).toBe('#FFFF00')
        await click('Discard edits & load latest')
        expect(visual()).toEqual({ fontSize: 'default', density: 'compact', custom: 'custom' })
        expect(themeColor()).toBe('#0000FF')
        expect(button('Save changes').disabled).toBe(true)
    })
    it('adopts a clean external save, protects dirty visual edits, and clears every color after restoring the default', async () => {
        const saved: Settings = { ...original(), revision: 1, appearance: { ...original().appearance, fontSize: 'large', density: 'compact', accentColor: '#aa00ff' } }
        props.settings.load = vi.fn().mockResolvedValueOnce(original()).mockResolvedValue(saved)
        await render()
        await group('appearance')
        await changed()
        expect(visual()).toEqual({ fontSize: 'large', density: 'compact', custom: 'custom' })
        await choosePreference('Text size', 'default')
        await changed()
        expect(vi.spyOn(props.settings, 'load')).toHaveBeenCalledTimes(2)
        expect(document.documentElement.dataset.fontSize).toBe('default')
        expect(element.textContent).toContain('Settings changed in another page')
        await choosePreference('Color code', '#ffff00')
        expect(document.documentElement.dataset.tint).toBe('custom')
        await choosePreset('default')
        expect(document.documentElement.dataset.accent).toBeUndefined()
        expect(document.documentElement.dataset.tint).toBeUndefined()
        expect(themeColor()).toBe('Default')
        for (const property of Array.from(document.documentElement.style)) expect(property).not.toMatch(/^--ui-(?:accent|tint)-/)
        await click('Save changes')
        expect(vi.spyOn(props.settings, 'save').mock.calls[0]![0].appearance.accentColor).toBeNull()
    })
    it('previews, saves and discards a background tint of its own', async () => {
        const stored: Settings = { ...original(), appearance: { ...original().appearance, accentColor: '#c81e2e' } }
        props.settings.load = vi.fn(async () => stored)
        await render()
        await group('appearance')
        const tint = () => document.documentElement.style.getPropertyValue('--ui-tint-dark')
        expect([themeColor(), tint()]).toEqual(['Red', '#fdba74'])
        await act(async () => { element.querySelector<HTMLInputElement>('input[name="theme-color-part"][value="tint"]')!.click() })
        await choosePreference('Color code', '#BBE67A')
        expect([themeColor(), tint()]).toEqual(['#C81E2E', '#bbe67a'])
        await click('Save changes')
        expect(vi.spyOn(props.settings, 'save').mock.calls[0]![0].appearance).toEqual({ ...stored.appearance, backgroundTint: '#bbe67a' })
        await click('Match automatically')
        expect([themeColor(), tint()]).toEqual(['Red', '#fdba74'])
        await click('Save changes')
        expect(vi.spyOn(props.settings, 'save').mock.calls[1]![0].appearance).toEqual(stored.appearance)
        expect('backgroundTint' in vi.spyOn(props.settings, 'save').mock.calls[1]![0].appearance).toBe(false)
    })
    it('keeps programmatic control changes behind the same busy owner as every other General edit', async () => {
        const pending = deferred<Settings>()
        props.settings.save = vi.fn(() => pending.promise)
        await render()
        await group('appearance')
        await choosePreference('Text size', 'large')
        await choosePreference('Color code', '#ffff00')
        await click('Save changes')
        expect(element.querySelector('input[name="density"]:checked')!.matches(':disabled')).toBe(true)
        await choosePreference('Text size', 'default')
        await choosePreference('Interface density', 'compact')
        await choosePreference('Color code', '#000000')
        expect(visual()).toEqual({ fontSize: 'large', density: 'comfortable', custom: 'custom' })
        expect(vi.spyOn(props.settings, 'save')).toHaveBeenCalledTimes(1)
        const captured = vi.spyOn(props.settings, 'save').mock.calls[0]![0]
        await act(async () => { pending.resolve({ ...captured, revision: 1 }) })
        expect(themeColor()).toBe('#FFFF00')
        expect(document.documentElement.dataset.density).toBe('comfortable')
    })
})

describe('Options Settings read ownership', () => {

    it('keeps an issued General transaction and its global result through a later read failure', async () => {
        const cleared = deferred<undefined>()
        props.history.clear = vi.fn(() => cleared.promise)
        props.settings.load = vi.fn().mockResolvedValueOnce(original()).mockRejectedValueOnce(new Error('current read failed')).mockResolvedValueOnce(latest())
        await render()
        await group('learning')
        await click('Clear history')
        await click('Delete all entries')
        expect(vi.spyOn(props.history, 'clear')).toHaveBeenCalledTimes(1)
        await click('Providers')
        const retained = element.querySelector<HTMLInputElement>('[data-settings-item-name]')!
        await changed()
        expect(element.querySelector('.settings-panels')?.hasAttribute('hidden')).toBe(true)
        expect(element.querySelector('.save-state')?.textContent).toBe('Cannot read settings')
        expect(button('Save changes').disabled).toBe(true)
        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(retained, 'blocked edit')
            retained.dispatchEvent(new Event('input', { bubbles: true }))
            button('Save changes').click()
            cleared.resolve(undefined)
        })
        expect(element.querySelector('[data-general-activity]')).toBeNull()
        expect(vi.spyOn(props.settings, 'save')).not.toHaveBeenCalled()
        expect(vi.spyOn(props.history, 'clear')).toHaveBeenCalledTimes(1)
        expect(vi.spyOn(props.connectionTest, 'test')).not.toHaveBeenCalled()
        await click('Reload')
        expect(element.querySelector('.settings-panels')?.hasAttribute('hidden')).toBe(false)
        expect(element.querySelector<HTMLInputElement>('[data-settings-item-name]')?.value).toBe(original().providers[0]!.name)
    })

    it('reports the current group transaction when a read error hides that same group', async () => {
        const cleared = deferred<undefined>()
        props.history.clear = vi.fn(() => cleared.promise)
        props.settings.load = vi.fn().mockResolvedValueOnce(original()).mockRejectedValueOnce(new Error('current read failed')).mockResolvedValueOnce(latest())
        await render()
        await group('learning')
        await click('Clear history')
        await click('Delete all entries')
        await changed()
        expect(element.querySelector('.settings-panels')?.hasAttribute('hidden')).toBe(true)
        expect(element.querySelector('[data-general-activity]')).toBeNull()
        expect(element.querySelector('[data-general-activity]')).toBeNull()
        await act(async () => cleared.resolve(undefined))
        expect(element.querySelector('[data-general-activity]')).toBeNull()
        expect(vi.spyOn(props.history, 'clear')).toHaveBeenCalledTimes(1)
        expect(vi.spyOn(props.settings, 'save')).not.toHaveBeenCalled()
        expect(vi.spyOn(props.connectionTest, 'test')).not.toHaveBeenCalled()
        await click('Reload')
        expect(element.querySelector('.settings-panels')?.hasAttribute('hidden')).toBe(false)
        expect(vi.spyOn(props.history, 'clear')).toHaveBeenCalledTimes(1)
    })

    it.each([true, false])('ignores an old %s outcome after the newer read succeeds', async (success) => {
        const a = deferred<Settings>(), b = deferred<Settings>()
        props.settings.load = vi.fn().mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise)
        await render()
        await changed()
        await act(async () => { b.resolve(latest()) })
        await act(async () => { if (success) a.resolve(original()); else a.reject(new Error('old load failure')) })
        expect(theme()).toBe('dark')
        expect(alerts()).toBe('')
        expect(vi.spyOn(props.settings, 'save')).not.toHaveBeenCalled()
    })

    it('retains a latest failure when an older success arrives', async () => {
        const a = deferred<Settings>(), b = deferred<Settings>()
        props.settings.load = vi.fn().mockResolvedValueOnce(original()).mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise)
        await render()
        await changed()
        await changed()
        await act(async () => { b.reject(new Error('current load failure')); a.resolve(latest()) })
        expect(theme()).toBe('light')
        expect(alerts()).toContain('Could not load settings')
    })

    it('keeps a failed initial read locked through notifications until an explicit Reload succeeds', async () => {
        props.settings.load = vi.fn().mockRejectedValueOnce(new Error('first load failure')).mockResolvedValueOnce(latest())
        await render()
        expect(alerts()).toContain('Could not load settings')
        expect(element.querySelector('input[name="theme"]')).toBeNull()
        await changed()
        expect(alerts()).toContain('Could not load settings')
        expect(vi.spyOn(props.settings, 'load')).toHaveBeenCalledTimes(1)
        await click('Reload')
        expect(alerts()).toBe('')
        expect(theme()).toBe('dark')
    })

    it.each([true, false])('rejects an old %s load after Save adopts the worker answer', async (success) => {
        const a = deferred<Settings>()
        props.settings.load = vi.fn().mockResolvedValueOnce(original()).mockReturnValueOnce(a.promise)
        await render()
        await changed()
        await chooseTheme()
        await click('Save changes')
        expect(vi.spyOn(props.settings, 'save')).toHaveBeenCalledTimes(1)
        await act(async () => { if (success) a.resolve(original()); else a.reject(new Error('old load failure')) })
        expect(theme()).toBe('dark')
        expect(element.querySelector('.save-state')?.textContent).toBe('Saved')
        expect(alerts()).toBe('')
    })

    it.each([true, false])('rejects an old %s load after Reset adopts revision zero', async (success) => {
        const a = deferred<Settings>()
        props.settings.load = vi.fn().mockResolvedValueOnce(original()).mockReturnValueOnce(a.promise)
        await render()
        await changed()
        await click('Reset all settings')
        await click('Reset now')
        await act(async () => { if (success) a.resolve(original()); else a.reject(new Error('old load failure')) })
        expect(vi.spyOn(props.settings, 'reset')).toHaveBeenCalledTimes(1)
        expect(theme()).toBe('system')
        expect(element.querySelector('.save-state')?.textContent).toBe('Saved')
        expect(alerts()).toBe('')
    })

    it('sends only one same-tick Discard load and permits a manual retry after failure', async () => {
        const reload = deferred<Settings>()
        props.settings.load = vi.fn().mockResolvedValueOnce(original()).mockReturnValueOnce(reload.promise).mockResolvedValueOnce(latest())
        await render()
        await chooseTheme()
        await changed()
        const discard = button('Discard edits & load latest')
        await act(async () => { discard.click(); discard.click() })
        expect(vi.spyOn(props.settings, 'load')).toHaveBeenCalledTimes(2)
        expect(discard.disabled).toBe(true)
        await act(async () => { reload.reject(new Error('reload failed')) })
        expect(theme()).toBe('dark')
        expect(alerts()).toContain('Could not reload settings')
        expect(button('Save changes').disabled).toBe(true)
        await click('Discard edits & load latest')
        expect(alerts()).toBe('')
        expect(element.querySelector('.save-state')?.textContent).toBe('Saved')
        expect(button('Save changes').disabled).toBe(true)
    })

    it.each(['transport', 'invalid-response', 'settings-unreadable'])('keeps the initial %s recovery boundary', async (reason) => {
        props.settings.load = vi.fn().mockRejectedValue(new RequestError({ code: 'CONFIG_INVALID', message: 'Safe configuration failure.', retryable: false, reason }))
        await render()
        const reset = Array.from(element.querySelectorAll('button')).find((node) => node.textContent === 'Reset all settings')
        expect(Boolean(reset)).toBe(reason === 'settings-unreadable')
        expect(button('Providers').disabled).toBe(true)
        expect(element.querySelector('[data-settings-item-name]')).toBeNull()
        expect(vi.spyOn(props.settings, 'reset')).not.toHaveBeenCalled()
    })
})

describe('Options sources, lifecycles and explicit focus', () => {
    it.each([true, false])('rejects a replaced source read %s and starts with only the new source', async (success) => {
        const old = deferred<Settings>(), fresh = deferred<Settings>()
        props.settings.load = vi.fn(() => old.promise)
        await render()
        props = { ...props, settings: { ...props.settings, load: vi.fn(() => fresh.promise) } }
        await render()
        await act(async () => { if (success) old.resolve(original()); else old.reject(new Error('old source')) })
        expect(button('Providers').disabled).toBe(true)
        expect(element.querySelector('[data-settings-item-name]')).toBeNull()
        expect(alerts()).toBe('')
        await act(async () => { fresh.resolve(latest()) })
        expect(theme()).toBe('dark')
        expect(listeners.size).toBe(1)
        props = { ...props, backupOptions: { ...props.backupOptions } }
        await render()
        expect(vi.spyOn(props.settings, 'load')).toHaveBeenCalledTimes(1)
    })

    it.each([true, false])('does not let an old Save %s release the new source Save or restore old feedback', async (success) => {
        const old = deferred<Settings>(), fresh = deferred<Settings>()
        props.settings.save = vi.fn(() => old.promise)
        await render()
        await chooseTheme()
        await click('Save changes')
        props = { ...props, settings: { ...props.settings, load: vi.fn(async () => latest()), save: vi.fn(() => fresh.promise) } }
        await render()
        await chooseTheme('light')
        await click('Save changes')
        await act(async () => { if (success) old.resolve(original()); else old.reject(new Error('old save')) })
        expect(button('Saving…').disabled).toBe(true)
        expect(theme()).toBe('light')
        expect(alerts()).toBe('')
        await act(async () => { fresh.resolve({ ...original(), revision: 2 }) })
        expect(button('Save changes').disabled).toBe(true)
        expect(element.querySelector('.save-state')?.textContent).toBe('Saved')
    })

    it.each([true, false])('never revives a StrictMode cleanup read %s', async (success) => {
        const old = deferred<Settings>(), current = deferred<Settings>()
        props.settings.load = vi.fn().mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise)
        await render(true)
        expect(vi.spyOn(props.settings, 'load')).toHaveBeenCalledTimes(2)
        await act(async () => { current.resolve(latest()); if (success) old.resolve(original()); else old.reject(new Error('cleaned up read')) })
        expect(theme()).toBe('dark')
        expect(alerts()).toBe('')
        await act(async () => { root.unmount() })
        mounted = false
        expect(listeners.size).toBe(0)
    })

    it.each([true, false])('restores Discard focus only when the user has %s kept the original focus intent', async (kept) => {
        const reload = deferred<Settings>()
        props.settings.load = vi.fn().mockResolvedValueOnce(original()).mockReturnValueOnce(reload.promise)
        await render()
        await chooseTheme()
        await changed()
        const discard = button('Discard edits & load latest')
        await act(async () => { discard.focus(); discard.click() })
        const other = document.createElement('button')
        element.append(other)
        if (!kept) other.focus()
        await act(async () => { reload.resolve(latest()) })
        expect(document.activeElement).toBe(kept ? button('Appearance') : other)
        other.remove()
    })

    it('restores a disabled Save to the current destination and a Data reset to its remaining button', async () => {
        await render()
        await chooseTheme()
        await act(async () => { const save = button('Save changes'); save.focus(); save.click() })
        expect(document.activeElement).toBe(button('Appearance'))
        await click('Reset all settings')
        await act(async () => { const reset = button('Reset now'); reset.focus(); reset.click() })
        expect(document.activeElement).toBe(button('Reset all settings'))
    })

    it('restores a disappearing unreadable placeholder Reset to the current tab', async () => {
        props.settings.load = vi.fn().mockRejectedValueOnce(new RequestError({ code: 'CONFIG_INVALID', message: 'Unreadable.', retryable: false, reason: 'settings-unreadable' }))
        await render()
        await click('Reset all settings')
        await act(async () => { const reset = button('Reset now'); reset.focus(); reset.click() })
        expect(document.activeElement).toBe(button('Providers'))
        expect(alerts()).toBe('')
    })
})

describe('Options draft and local Settings replacements', () => {
    it('keeps a validation error with its draft and drops it when the draft is discarded', async () => {
        await render()
        await act(async () => {
            const name = element.querySelector<HTMLInputElement>('input[value="Test Provider"]')!
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(name, '')
            name.dispatchEvent(new Event('input', { bubbles: true }))
        })
        await click('Save changes')
        const validation = alerts()
        expect(validation).not.toBe('')
        expect(vi.spyOn(props.settings, 'save')).not.toHaveBeenCalled()
        await changed()
        expect(alerts()).toContain(validation)
        await click('Discard edits & load latest')
        expect(alerts()).toBe('')
        expect(element.querySelector('.save-state')?.textContent).toBe('Saved')
        expect(button('Save changes').disabled).toBe(true)
    })

    it.each(['save', 'reset', 'import'])('keeps the draft and operation failure after a superseded read outlives a failed %s', async (kind) => {
        const old = deferred<Settings>()
        props.settings.load = vi.fn().mockResolvedValue(original())
        await render()
        if (kind === 'import') await chooseFile(latest())
        props.settings.load = vi.fn().mockReturnValueOnce(old.promise).mockResolvedValue(original())
        await changed()
        if (kind === 'reset') {
            props.settings.reset = vi.fn().mockRejectedValueOnce(new Error('reset failed'))
            await click('Reset all settings')
            await click('Reset now')
        } else if (kind === 'save') {
            props.settings.save = vi.fn().mockRejectedValueOnce(new Error('save failed'))
            await chooseTheme()
            await click('Save changes')
        } else {
            props.settings.save = vi.fn().mockRejectedValueOnce(new Error('import save failed'))
            await click('Import')
            await click('Import now')
        }
        const failure = kind === 'import' ? element.querySelector('[data-backup-results]')?.textContent ?? '' : alerts()
        expect(failure).not.toBe('')
        await act(async () => { old.resolve({ ...latest(), appearance: { theme: 'system', language: 'en', fontSize: 'default', density: 'comfortable', accentColor: null } }) })
        expect(theme()).toBe(kind === 'save' ? 'dark' : 'light')
        expect(kind === 'import' ? element.querySelector('[data-backup-results]')?.textContent : alerts()).toBe(failure)
        expect(element.textContent).not.toContain('Settings saved.')
        expect(element.textContent).not.toContain('Settings were reset to their defaults.')
    })

    it.each([true, false])('invalidates a pending external %s read at edit time and keeps the external-change choice', async (success) => {
        const old = deferred<Settings>()
        props.settings.load = vi.fn().mockResolvedValueOnce(original()).mockReturnValueOnce(old.promise)
        await render()
        await changed()
        await chooseTheme()
        await act(async () => { if (success) old.resolve(original()); else old.reject(new Error('old external read')) })
        await changed()
        expect(theme()).toBe('dark')
        expect(button('Discard edits & load latest').disabled).toBe(false)
        expect(alerts()).not.toContain('Could not load settings')
        expect(vi.spyOn(props.settings, 'load')).toHaveBeenCalledTimes(2)
        expect(vi.spyOn(props.settings, 'save')).not.toHaveBeenCalled()
    })

    it.each([true, false])('coalesces notifications during a %s Save without retrying the write', async (success) => {
        const save = deferred<Settings>()
        props.settings.save = vi.fn(() => save.promise)
        props.settings.load = vi.fn().mockResolvedValueOnce(original()).mockResolvedValue({ ...original(), revision: 2 })
        await render()
        await group('reset')
        const resetButton = button('Reset all settings')
        await chooseTheme()
        const saveButton = button('Save changes')
        await act(async () => { saveButton.click(); saveButton.click(); resetButton.click() })
        expect(vi.spyOn(props.settings, 'save')).toHaveBeenCalledTimes(1)
        expect(vi.spyOn(props.settings, 'reset')).not.toHaveBeenCalled()
        expect(element.querySelector('input[name="theme"]')?.matches(':disabled')).toBe(true)
        await changed()
        await changed()
        await changed()
        expect(vi.spyOn(props.settings, 'load')).toHaveBeenCalledTimes(1)
        await act(async () => { if (success) save.resolve(latest()); else save.reject(new Error('save failed')) })
        expect(vi.spyOn(props.settings, 'save')).toHaveBeenCalledTimes(1)
        expect(vi.spyOn(props.connectionTest, 'test')).not.toHaveBeenCalled()
        if (success) {
            expect(vi.spyOn(props.settings, 'load')).toHaveBeenCalledTimes(2)
            expect(theme()).toBe('light')
            expect(element.querySelector('.save-state')?.textContent).toBe('Saved')
        } else {
            expect(vi.spyOn(props.settings, 'load')).toHaveBeenCalledTimes(1)
            expect(theme()).toBe('dark')
            expect(alerts()).toContain('Could not save settings')
            expect(button('Discard edits & load latest').disabled).toBe(false)
            await click('Discard edits & load latest')
            expect(alerts()).toContain('Could not save settings')
            expect(button('Save changes').disabled).toBe(true)
        }
    })

    it('keeps a Save failure separate from a successful background read', async () => {
        props.settings.save = vi.fn().mockRejectedValueOnce(new Error('save failed'))
        await render()
        await chooseTheme()
        await click('Save changes')
        expect(alerts()).toContain('Could not save settings')
        const before = element.querySelector('.save-area')?.textContent
        await changed()
        expect(alerts()).toContain('Could not save settings')
        expect(element.querySelector('.save-area')?.textContent).toBe(before)
        expect(element.textContent).not.toContain('Save and authorize')
    })

    it('retires the previous probe failure when replacement settings are adopted', async () => {
        let handlers: TranslationStreamHandlers | undefined
        props.connectionTest.test = vi.fn<AppProps['connectionTest']['test']>((_input, next) => { handlers = next; return { requestId: 'probe', cancel: vi.fn() } })
        await render()
        await click('Test connection')
        await act(async () => { handlers!.onFailed({ code: 'NETWORK_FAILED', message: 'Probe failed.', retryable: true }) })
        expect(alerts()).toContain('Could not reach the provider')
        await changed()
        expect(alerts()).not.toContain('Could not reach the provider')
        expect(button('Test connection').disabled).toBe(false)
        expect(vi.spyOn(props.connectionTest, 'test')).toHaveBeenCalledTimes(1)
    })

    it.each([true, false])('adopts Settings Import once and rejects the old %s read while later database batches remain pending', async (success) => {
        const old = deferred<Settings>()
        const history = deferred<{ added: number; updated: number; skipped: number; overflow: number; pruned: number }>()
        props.settings.load = vi.fn().mockResolvedValueOnce(original()).mockResolvedValueOnce(original()).mockReturnValueOnce(old.promise).mockResolvedValue(original())
        props.backup.importHistory = vi.fn(() => history.promise)
        await render()
        await chooseFile(latest(), true)
        await changed()
        await click('Import')
        const now = button('Import now')
        await act(async () => { now.click(); now.click(); button('Reset').click(); button('Save changes').click() })
        expect(vi.spyOn(props.settings, 'save')).toHaveBeenCalledTimes(1)
        expect(theme()).toBe('dark')
        expect(button('Reset').disabled).toBe(true)
        expect(button('Translation').disabled).toBe(true)
        await act(async () => { if (success) old.resolve(original()); else old.reject(new Error('old import read')) })
        expect(theme()).toBe('dark')
        await act(async () => { history.reject(new Error('later history batch failed')) })
        expect(theme()).toBe('dark')
        expect(element.querySelector('[data-backup-results]')?.textContent).toContain('Settings replaced.')
        expect(button('Reset').disabled).toBe(false)
        expect(vi.spyOn(props.backup, 'importVocabulary')).not.toHaveBeenCalled()
        expect(alerts()).not.toContain('Could not load settings')
    })
})


describe('current action format editor and Settings owner', () => {
    const formatControl = (): HTMLInputElement => {
        const radio = nativeOptionsControl(element, 'Result format') as HTMLInputElement | undefined
        if (!radio) throw new Error('Missing checked result format radio')
        return radio
    }
    const chooseFormat = async (format: string) => { await act(async () => { changeNativeOptionsChoice(formatControl(), format) }) }
    it('creates inherited custom actions, keeps existing choices through ordering and restores only missing built-ins', async () => {
        const settings = original()
        settings.actions = [{ ...settings.actions[0]!, outputRenderingFormat: 'text' }, { id: 'kept-custom', kind: 'custom', name: 'Kept custom', outputRenderingFormat: 'markdown', systemTemplate: 'Explain.', userTemplate: '{{text}}', overrides: [] }]
        props.settings.load = vi.fn(async () => settings)
        await render()
        await click('Actions')
        expect(formatControl().value).toBe('text')
        expect(Array.from(formatControl().closest('[role="radiogroup"]')!.querySelectorAll<HTMLInputElement>('input[type="radio"]')).map(option => option.value)).toEqual(['inherit', 'text', 'markdown'])
        await click('Add action')
        expect(formatControl().value).toBe('inherit')
        await chooseFormat('markdown')
        await click('Reorder actions')
        await act(async () => { element.querySelector<HTMLButtonElement>('[aria-label="Move New action up"]')!.click() })
        expect(formatControl().value).toBe('markdown')
        await click('Restore missing built-ins')
        await click('Save changes')
        const saved = vi.spyOn(props.settings, 'save').mock.calls[0]![0]
        expect(saved.actions.find(action => action.id === 'translate')?.outputRenderingFormat).toBe('text')
        expect(saved.actions.find(action => action.id === 'kept-custom')?.outputRenderingFormat).toBe('markdown')
        expect(saved.actions.find(action => action.id === 'created-id')?.outputRenderingFormat).toBe('markdown')
        expect(saved.actions.filter(action => ['polish', 'summarize', 'analyze'].includes(action.id)).map(action => action.outputRenderingFormat)).toEqual(['inherit', 'inherit', 'inherit'])
        expect(vi.spyOn(props.connectionTest, 'test')).not.toHaveBeenCalled()
    })
    it('keeps a format draft and blocks same-tick edits while its exact Save is pending', async () => {
        const gate = deferred<Settings>()
        props.settings.save = vi.fn(() => gate.promise)
        await render()
        await click('Actions')
        const before = original().actions[0]!
        await chooseFormat('text')
        expect(vi.spyOn(props.settings, 'save')).not.toHaveBeenCalled()
        await act(async () => { button('Save changes').click(); changeNativeOptionsChoice(formatControl(), 'markdown') })
        const saved = vi.spyOn(props.settings, 'save').mock.calls[0]![0]
        expect(saved.actions[0]).toEqual({ ...before, outputRenderingFormat: 'text' })
        expect(formatControl().matches(':disabled')).toBe(true)
        await changed()
        expect(vi.spyOn(props.settings, 'load')).toHaveBeenCalledTimes(1)
        const committed = { ...saved, revision: saved.revision + 1 }
        vi.spyOn(props.settings, 'load').mockResolvedValue(committed)
        await act(async () => { gate.resolve(committed) })
        expect(formatControl().value).toBe('text')
        expect(vi.spyOn(props.settings, 'save')).toHaveBeenCalledTimes(1)
        expect(button('Save changes').disabled).toBe(true)
    })
    it('retains an unsaved format after a failed Save and a dirty notification', async () => {
        props.settings.save = vi.fn(async () => { throw new Error('Controlled failure') })
        await render()
        await click('Actions')
        await chooseFormat('text')
        await click('Save changes')
        await changed()
        expect(formatControl().value).toBe('text')
        expect(button('Save changes').disabled).toBe(false)
        expect(vi.spyOn(props.settings, 'load')).toHaveBeenCalledTimes(1)
        expect(vi.spyOn(props.connectionTest, 'test')).not.toHaveBeenCalled()
    })
})
