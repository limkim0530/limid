import { afterEach, describe, expect, it, vi } from 'vitest'
import { createProviderOptionsNavigator, createProviderOptionsSubscription } from './options-provider-navigation'

const optionsUrl = 'chrome-extension://extension/options.html'
const sidepanelUrl = 'chrome-extension://extension/sidepanel.html'
const context: chrome.runtime.ExtensionContext = {
    contextId: 'options-context', contextType: 'TAB', tabId: 7, windowId: 2, frameId: 0,
    documentId: 'live-document', documentUrl: optionsUrl, documentOrigin: 'chrome-extension://extension', incognito: false,
}
const identity = { tabId: 7, documentId: 'live-document' }
function deferred<T>() {
    let resolve!: (value: T) => void
    const promise = new Promise<T>(done => { resolve = done })
    return { promise, resolve }
}
function fixture() {
    const listeners = new Set<Parameters<typeof chrome.runtime.onMessage.addListener>[0]>()
    const tabs = { query: vi.fn(async () => [{ id: 7 }]), getCurrent: vi.fn(async () => ({ id: 7 })) }
    let result: unknown = 'selected', ready = true
    const runtime = {
        id: 'extension', getURL: (path: string) => 'chrome-extension://extension/' + path,
        getContexts: vi.fn(async () => [context]), sendMessage: vi.fn(async (message: unknown): Promise<unknown> => {
            const type = (message as { type: string }).type
            return type === 'options.navigation.query' ? ready ? 'ready' : undefined : type === 'options.destination.show' ? result : 'observed'
        }),
        onMessage: { addListener: (listener: Parameters<typeof chrome.runtime.onMessage.addListener>[0]) => { listeners.add(listener) },
            removeListener: (listener: Parameters<typeof chrome.runtime.onMessage.addListener>[0]) => { listeners.delete(listener) } },
    }
    const sender = createProviderOptionsNavigator(tabs as unknown as Parameters<typeof createProviderOptionsNavigator>[0], runtime)
    const subscribe = createProviderOptionsSubscription(tabs as unknown as Parameters<typeof createProviderOptionsSubscription>[0], runtime)
    const receive = (message: unknown = { type: 'options.destination.show', ...identity, destination: 'providers' }, from: chrome.runtime.MessageSender = { id: 'extension', url: sidepanelUrl }) => {
        const reply = vi.fn()
        for (const listener of listeners) listener(message, from, reply)
        return reply
    }
    const announce = (documentId = identity.documentId, tabId = identity.tabId) => receive({ type: 'options.navigation.ready', tabId, documentId },
        { id: 'extension', url: optionsUrl, documentId, tab: { id: tabId } as chrome.tabs.Tab })
    const navigations = () => runtime.sendMessage.mock.calls.filter(([message]) => (message as { type: string }).type === 'options.destination.show')
    return { tabs, runtime, sender, subscribe, receive, announce, navigations, listeners, setResult: (value: unknown) => { result = value }, notReady: () => { ready = false } }
}
const flush = async () => { for (let step = 0; step < 12; step++) await Promise.resolve() }
afterEach(() => vi.useRealTimers())

describe('current Options document navigation', () => {
    it.each(['providers', 'vocabulary', 'data'] as const)('locates the active document, proves readiness and selects only %s', async destination => {
        const { sender, tabs, runtime, setResult, listeners, navigations } = fixture()
        const show = { providers: sender.showProviders, vocabulary: sender.showVocabulary, data: sender.showData }[destination]
        expect(await show(() => true)).toBe('selected')
        expect(tabs.query).toHaveBeenCalledWith({ active: true, lastFocusedWindow: true })
        expect(runtime.getContexts).toHaveBeenCalledWith({ contextTypes: ['TAB'], tabIds: [7], documentUrls: [optionsUrl] })
        expect(runtime.sendMessage.mock.calls[0]).toEqual([{ type: 'options.navigation.query', ...identity }])
        expect(navigations()).toEqual([[{ type: 'options.destination.show', ...identity, destination }]])
        setResult('busy'); expect(await show(() => true)).toBe('busy')
        setResult('unrecognized'); expect(await show(() => true)).toBeUndefined()
        expect(listeners.size).toBe(0)
    })

    it('listens before opening and consumes a cold document only after its subscription and read are ready', async () => {
        const f = fixture(), opened = deferred<undefined>()
        f.notReady()
        const pending = f.sender.showVocabulary(() => true, () => opened.promise)
        expect(f.listeners.size).toBe(1)
        f.announce()
        opened.resolve(undefined)
        expect(await pending).toBe('selected')
        expect(f.navigations()).toHaveLength(1)
        expect(f.runtime.sendMessage).toHaveBeenCalledTimes(1)
        expect(f.listeners.size).toBe(0)
    })

    it('waits for a real ready event when the cold tab has no document context yet', async () => {
        const f = fixture()
        f.runtime.getContexts.mockResolvedValueOnce([])
        const pending = f.sender.showVocabulary(() => true)
        await flush()
        expect(f.navigations()).toHaveLength(0)
        f.announce('unrelated', 8)
        await flush()
        expect(f.navigations()).toHaveLength(0)
        f.announce()
        expect(await pending).toBe('selected')
        expect(f.runtime.getContexts).toHaveBeenCalledTimes(2)
    })

    it('rejects forged ready events and aborts a pending cold navigation without replay', async () => {
        const f = fixture(), controller = new AbortController()
        f.notReady()
        f.runtime.sendMessage.mockRejectedValueOnce(Error('no receiver'))
        const pending = f.sender.showVocabulary(() => true, undefined, controller.signal)
        await flush()
        for (const from of [{ id: 'other', url: optionsUrl }, { id: 'extension', url: sidepanelUrl },
            { id: 'extension', url: optionsUrl, documentId: 'old', tab: { id: 7 } as chrome.tabs.Tab }]) {
            expect(f.receive({ type: 'options.navigation.ready', ...identity }, from)).not.toHaveBeenCalled()
        }
        controller.abort()
        expect(await pending).toBeUndefined()
        f.announce()
        expect(f.navigations()).toHaveLength(0)
        expect(f.listeners.size).toBe(0)
    })

    it('uses its deadline only to fail, and does not consume a late ready event', async () => {
        vi.useFakeTimers()
        const f = fixture(), settled = vi.fn()
        f.notReady()
        const pending = f.sender.showVocabulary(() => true)
        void pending.then(settled)
        await vi.advanceTimersByTimeAsync(9_999)
        expect(settled).not.toHaveBeenCalled()
        await vi.advanceTimersByTimeAsync(1)
        expect(await pending).toBeUndefined()
        f.announce()
        await vi.advanceTimersByTimeAsync(10_001)
        expect(f.navigations()).toHaveLength(0)
        expect(f.listeners.size).toBe(0)
    })

    it.each(['ambiguous', 'wrong-tab', 'wrong-page', 'wrong-type', 'no-document'] as const)('rejects a %s context', async kind => {
        const f = fixture()
        f.runtime.getContexts.mockResolvedValueOnce(kind === 'ambiguous' ? [context, context] : [{ ...context,
            ...(kind === 'wrong-tab' ? { tabId: 8 } : kind === 'wrong-page' ? { documentUrl: sidepanelUrl } : kind === 'wrong-type' ? { contextType: 'SIDE_PANEL' as const } : { documentId: '' }),
        }])
        expect(await f.sender.showProviders(() => true)).toBeUndefined()
        expect(f.runtime.sendMessage).not.toHaveBeenCalled()
    })

    it('rechecks the active tab after readiness and does not follow an unrelated tab', async () => {
        const f = fixture()
        f.tabs.query.mockResolvedValueOnce([{ id: 7 }]).mockResolvedValueOnce([{ id: 9 }])
        expect(await f.sender.showProviders(() => true)).toBeUndefined()
        expect(f.navigations()).toHaveLength(0)
    })

    it.each(['active-tab', 'context', 'recheck', 'reply'] as const)('retires the operation during %s', async stage => {
        const f = fixture(), held = deferred<unknown>()
        if (stage === 'active-tab') f.tabs.query.mockImplementationOnce(() => held.promise as Promise<{ id: number }[]>)
        if (stage === 'context') f.runtime.getContexts.mockImplementationOnce(() => held.promise as Promise<chrome.runtime.ExtensionContext[]>)
        if (stage === 'recheck') f.tabs.query.mockResolvedValueOnce([{ id: 7 }]).mockImplementationOnce(() => held.promise as Promise<{ id: number }[]>)
        if (stage === 'reply') f.runtime.sendMessage.mockResolvedValueOnce('ready').mockImplementationOnce(() => held.promise)
        let current = true
        const pending = f.sender.showProviders(() => current)
        await flush()
        current = false
        held.resolve(stage === 'context' ? [context] : stage === 'reply' ? 'busy' : [{ id: 7 }])
        expect(await pending).toBeUndefined()
        expect(f.navigations()).toHaveLength(stage === 'reply' ? 1 : 0)
        expect(f.listeners.size).toBe(0)
    })

    it('handles opening, lookup and message failures with one explicit attempt', async () => {
        const f = fixture()
        expect(await f.sender.showVocabulary(() => true, async () => { throw Error('open failed') })).toBeUndefined()
        f.tabs.query.mockRejectedValueOnce(Error('closed'))
        expect(await f.sender.showProviders(() => true)).toBeUndefined()
        f.runtime.getContexts.mockRejectedValueOnce(Error('closed'))
        expect(await f.sender.showProviders(() => true)).toBeUndefined()
        f.runtime.sendMessage.mockResolvedValueOnce('ready').mockRejectedValueOnce(Error('no receiver'))
        expect(await f.sender.showProviders(() => true)).toBeUndefined()
        expect(f.navigations()).toHaveLength(1)
        expect(f.listeners.size).toBe(0)
    })

    it('accepts only a known destination from this extension’s Side Panel to its own document', async () => {
        const f = fixture(), choose = vi.fn(() => 'selected' as const)
        const stop = f.subscribe(choose)
        expect(f.receive()).not.toHaveBeenCalled()
        await flush()
        expect(f.runtime.sendMessage).toHaveBeenCalledWith({ type: 'options.navigation.ready', ...identity })
        for (const message of [null, [], {}, { type: 'other', ...identity, destination: 'providers' },
            { type: 'options.destination.show', ...identity, tabId: -1, destination: 'providers' },
            { type: 'options.destination.show', ...identity, documentId: '', destination: 'providers' },
            { type: 'options.destination.show', ...identity, tabId: 8, destination: 'providers' },
            { type: 'options.destination.show', ...identity, documentId: 'old', destination: 'providers' },
            { type: 'options.destination.show', ...identity, destination: 'appearance' },
            { type: 'options.destination.show', ...identity, destination: 'providers', settings: {} }]) expect(f.receive(message)).not.toHaveBeenCalled()
        for (const from of [{ id: 'other', url: sidepanelUrl }, { id: 'extension', url: optionsUrl }, { id: 'extension', url: 'https://example.test/' }, { id: 'extension' }]) expect(f.receive(undefined, from)).not.toHaveBeenCalled()
        expect(choose).not.toHaveBeenCalled()
        expect(f.receive({ type: 'options.navigation.query', ...identity })).toHaveBeenCalledExactlyOnceWith('ready')
        expect(choose).not.toHaveBeenCalled()
        for (const destination of ['providers', 'vocabulary', 'data']) expect(f.receive({ type: 'options.destination.show', ...identity, destination })).toHaveBeenCalledExactlyOnceWith('selected')
        expect(choose.mock.calls).toEqual([['providers'], ['vocabulary'], ['data']])
        stop()
        expect(f.listeners.size).toBe(0)
        expect(f.receive()).not.toHaveBeenCalled()
    })

    it('does not retain an identity from a stopped subscription or its late initialization', async () => {
        const f = fixture(), held = deferred<chrome.runtime.ExtensionContext[]>()
        f.runtime.getContexts.mockImplementationOnce(() => held.promise)
        const old = vi.fn(() => 'selected' as const), stop = f.subscribe(old)
        await flush(); stop()
        f.tabs.getCurrent.mockResolvedValue({ id: 8 })
        f.runtime.getContexts.mockResolvedValue([{ ...context, tabId: 8, documentId: 'new-document' }])
        const next = vi.fn(() => 'busy' as const), stopNext = f.subscribe(next)
        await flush(); held.resolve([context]); await flush()
        expect(f.receive()).not.toHaveBeenCalled()
        expect(f.receive({ type: 'options.destination.show', tabId: 8, documentId: 'new-document', destination: 'vocabulary' })).toHaveBeenCalledExactlyOnceWith('busy')
        expect(old).not.toHaveBeenCalled()
        stopNext()
    })
})
