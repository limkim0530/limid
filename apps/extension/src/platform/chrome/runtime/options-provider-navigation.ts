/** Temporary navigation between extension pages; no Settings or Provider data. */
export type OptionsPageDestination = 'providers' | 'vocabulary' | 'data'
export type ProviderOptionsResult = 'selected' | 'busy'
export interface ProviderOptionsNavigator {
    showProviders: (current: () => boolean, open?: () => Promise<void>, signal?: AbortSignal) => Promise<ProviderOptionsResult | undefined>
    showVocabulary: (current: () => boolean, open?: () => Promise<void>, signal?: AbortSignal) => Promise<ProviderOptionsResult | undefined>
    showData: (current: () => boolean, open?: () => Promise<void>, signal?: AbortSignal) => Promise<ProviderOptionsResult | undefined>
}
export type ProviderOptionsSubscription = (choose: (destination: OptionsPageDestination) => ProviderOptionsResult) => () => void

type NavigationRuntime = Pick<typeof chrome.runtime, 'id' | 'getURL' | 'getContexts'> & {
    sendMessage(message: unknown): Promise<unknown>
    onMessage: Pick<typeof chrome.runtime.onMessage, 'addListener' | 'removeListener'>
}
interface Identity { tabId: number; documentId: string }
const validTab = (id: unknown): id is number => typeof id === 'number' && Number.isInteger(id) && id >= 0
const validDocument = (id: unknown): id is string => typeof id === 'string' && id.length > 0
function locator(message: unknown, type: string, count: number): Record<string, unknown> | undefined {
    if (!message || typeof message !== 'object' || Array.isArray(message)) return
    const fields = message as Record<string, unknown>
    return Object.keys(fields).length === count && fields.type === type && validTab(fields.tabId) && validDocument(fields.documentId) ? fields : undefined
}
function optionsContext(contexts: chrome.runtime.ExtensionContext[], tabId: number, url: string): chrome.runtime.ExtensionContext | undefined {
    const [context] = contexts
    return contexts.length === 1 && context?.contextType === 'TAB' && context.tabId === tabId
        && context.documentUrl === url && validDocument(context.documentId) ? context : undefined
}

/** Listen before Worker-owned options.open; a ready event or query proves subscription/read readiness. */
export function createProviderOptionsNavigator(tabs: Pick<typeof chrome.tabs, 'query'>, runtime: NavigationRuntime): ProviderOptionsNavigator {
    async function show(destination: OptionsPageDestination, current: () => boolean, open?: () => Promise<void>, signal?: AbortSignal): Promise<ProviderOptionsResult | undefined> {
        if (!current() || signal?.aborted) return
        const url = runtime.getURL('options.html')
        const lifetime = new AbortController()
        const stop = () => lifetime.abort()
        signal?.addEventListener('abort', stop, { once: true })
        let watchdog: ReturnType<typeof setTimeout> | undefined
        const retired = new Promise<undefined>(resolve => lifetime.signal.addEventListener('abort', () => resolve(undefined), { once: true }))
        const wait = <T,>(promise: Promise<T>) => Promise.race([promise, retired])
        const live = () => !lifetime.signal.aborted && current()
        let ready: Identity | undefined
        let notify: ((identity: Identity) => void) | undefined
        const listener = (message: unknown, sender: chrome.runtime.MessageSender, reply: (value: string) => void): void => {
            const fields = locator(message, 'options.navigation.ready', 3)
            if (!live() || !fields || sender.id !== runtime.id || sender.url !== url
                || sender.tab?.id !== fields.tabId || sender.documentId !== fields.documentId) return
            ready = { tabId: fields.tabId as number, documentId: fields.documentId as string }
            notify?.(ready)
            reply('observed')
        }
        runtime.onMessage.addListener(listener)
        const waitReady = (tabId: number, documentId?: string) => {
            const matches = (identity: Identity) => identity.tabId === tabId && (documentId === undefined || identity.documentId === documentId)
            if (ready && matches(ready)) return Promise.resolve(ready)
            watchdog ??= setTimeout(stop, 10_000)
            return wait(new Promise<Identity>(resolve => { notify = identity => { if (matches(identity)) resolve(identity) } }))
        }
        try {
            if (open) await wait(open())
            if (!live()) return
            const active = await wait(tabs.query({ active: true, lastFocusedWindow: true }))
            const tab = active?.[0]
            if (!live() || active?.length !== 1 || !validTab(tab?.id)) return
            const contexts = await wait(runtime.getContexts({ contextTypes: ['TAB'], tabIds: [tab.id], documentUrls: [url] }))
            if (!live() || !contexts) return
            let context = optionsContext(contexts, tab.id, url)
            if (!contexts.length) {
                const announced = await waitReady(tab.id)
                if (!live() || !announced) return
                const loaded = await wait(runtime.getContexts({ contextTypes: ['TAB'], tabIds: [tab.id], documentUrls: [url] }))
                context = loaded && optionsContext(loaded, tab.id, url)
                if (context?.documentId !== announced.documentId) return
            }
            if (!context) return
            const identity = { tabId: tab.id, documentId: context.documentId }
            if (ready?.tabId !== identity.tabId || ready.documentId !== identity.documentId) {
                const response: unknown = await wait(runtime.sendMessage({ type: 'options.navigation.query', ...identity }).catch(() => undefined))
                if (!live()) return
                if (response !== 'ready' && !await waitReady(identity.tabId, identity.documentId)) return
            }
            if (!live()) return
            const latest = await wait(tabs.query({ active: true, lastFocusedWindow: true }))
            if (!live() || latest?.length !== 1 || latest[0]?.id !== tab.id) return
            const reply: unknown = await wait(runtime.sendMessage({ type: 'options.destination.show', ...identity, destination }))
            return live() && (reply === 'selected' || reply === 'busy') ? reply : undefined
        } catch { return undefined }
        finally {
            if (watchdog !== undefined) clearTimeout(watchdog)
            signal?.removeEventListener('abort', stop)
            runtime.onMessage.removeListener(listener)
            notify = undefined
        }
    }
    return {
        showProviders: (current, open, signal) => show('providers', current, open, signal),
        showVocabulary: (current, open, signal) => show('vocabulary', current, open, signal),
        showData: (current, open, signal) => show('data', current, open, signal),
    }
}

/** Subscribe only after a successful Settings read. One live Options document owns every locator. */
export function createProviderOptionsSubscription(tabs: Pick<typeof chrome.tabs, 'getCurrent'>, runtime: NavigationRuntime): ProviderOptionsSubscription {
    return choose => {
        let active = true
        let identity: chrome.runtime.ExtensionContext | undefined
        const url = runtime.getURL('options.html')
        const sidepanelUrl = runtime.getURL('sidepanel.html')
        const listener = (message: unknown, sender: chrome.runtime.MessageSender, reply: (value: string) => void): void => {
            if (!active || !identity || sender.id !== runtime.id || sender.url !== sidepanelUrl) return
            const query = locator(message, 'options.navigation.query', 3)
            const navigation = locator(message, 'options.destination.show', 4)
            const fields = query ?? navigation
            if (fields?.tabId !== identity.tabId || fields.documentId !== identity.documentId) return
            if (query) reply('ready')
            else if (fields.destination === 'providers' || fields.destination === 'vocabulary' || fields.destination === 'data') reply(choose(fields.destination))
        }
        runtime.onMessage.addListener(listener)
        void tabs.getCurrent().then(async tab => {
            if (!active || !validTab(tab?.id)) return
            const contexts = await runtime.getContexts({ contextTypes: ['TAB'], tabIds: [tab.id], documentUrls: [url] })
            if (!active) return
            identity = optionsContext(contexts, tab.id, url)
            if (identity) void runtime.sendMessage({ type: 'options.navigation.ready', tabId: identity.tabId, documentId: identity.documentId }).catch(() => undefined)
        }).catch(() => undefined)
        return () => {
            active = false
            identity = undefined
            runtime.onMessage.removeListener(listener)
        }
    }
}
