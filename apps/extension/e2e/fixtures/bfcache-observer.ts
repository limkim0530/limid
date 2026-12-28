export interface BfcacheEvent {
    type: 'pagehide' | 'pageshow'
    persisted: boolean
    trusted: boolean
    now: number
    seq: number
}

export interface BfcacheSnapshot {
    status: 'current' | 'replaced' | 'disposed'
    token: string
    url: string
    timeOrigin: number
    events: BfcacheEvent[]
    total: number
    dropped: number
}

export interface BfcacheDocumentObserver {
    read(): BfcacheSnapshot
    dispose(): void
}

/** Serialized by Page.addInitScript: keep all runtime values inside this function. */
export function installBfcacheObserver({ key, urls }: { key: string; urls: readonly string[] }): BfcacheDocumentObserver | undefined {
    if (window.top !== window || !urls.includes(location.href)) return
    if (Reflect.has(window, key)) throw new Error('Cache observer already installed in this document')
    const ownerDocument = document, token = crypto.randomUUID(), url = location.href, timeOrigin = performance.timeOrigin
    let ownerRoot = document.documentElement, retired = false, disposed = false, total = 0, dropped = 0
    const events: BfcacheEvent[] = []
    const current = (): boolean => {
        if (document !== ownerDocument || ownerRoot && (document.documentElement !== ownerRoot || !ownerRoot.isConnected)) retired = true
        return !retired && !disposed
    }
    const rootReady = (): void => { if (!ownerRoot && document === ownerDocument) ownerRoot = document.documentElement }
    const transition = (event: PageTransitionEvent): void => {
        rootReady()
        if (!current()) return
        events.push({ type: event.type as BfcacheEvent['type'], persisted: event.persisted, trusted: event.isTrusted, now: performance.now(), seq: ++total })
        if (events.length > 16) { events.shift(); dropped += 1 }
    }
    const observer: BfcacheDocumentObserver = {
        read() {
            current()
            return { status: disposed ? 'disposed' : retired ? 'replaced' : 'current', token, url, timeOrigin, events: events.map(event => ({ ...event })), total, dropped }
        },
        dispose() {
            if (disposed) return
            disposed = true
            window.removeEventListener('pageshow', transition, true)
            window.removeEventListener('pagehide', transition, true)
            document.removeEventListener('DOMContentLoaded', rootReady, true)
            Reflect.deleteProperty(window, key)
        },
    }
    Object.defineProperty(window, key, { value: observer, configurable: true })
    window.addEventListener('pageshow', transition, { capture: true, passive: true })
    window.addEventListener('pagehide', transition, { capture: true, passive: true })
    document.addEventListener('DOMContentLoaded', rootReady, { capture: true, once: true, passive: true })
    return observer
}
