import type { RuntimeResponseV1, WorkbenchSnapshot } from '@limid/contracts'
import { TranslationError } from '@limid/core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { memorySettings, TEST_SETTINGS } from '../test-utils/fakes'
import type { DiagnosticEvent } from './diagnostics'
import { createRegionCaptureHandler, isCapturablePage, REGION_SESSION_TTL_MS, type RegionCaptureDeps, type RegionCaptureTab } from './region-capture-handler'

const JPEG = 'data:image/jpeg;base64,/9j/4AAQ'
const TAB = { id: 4, windowId: 2, url: 'https://example.com/article' }
const snapshot: WorkbenchSnapshot = { text: 'Hello', sourceLanguage: 'auto', targetLanguage: 'zh-Hans', actionId: 'translate', result: '', outputRenderingFormat: 'inherit', status: 'idle' }

function deferred<T>() {
    let resolve!: (value: T) => void
    let reject!: (reason: unknown) => void
    const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
    return { promise, resolve, reject }
}

function setup(overrides: Partial<RegionCaptureDeps> = {}) {
    const events: DiagnosticEvent[] = []
    const calls: string[] = []
    const mounted: { tabId: number; session: string }[] = []
    const handoffs: { windowId: number; snapshot: WorkbenchSnapshot }[] = []
    let ids = 0
    const deps: RegionCaptureDeps = {
        settings: memorySettings({ ...TEST_SETTINGS, appearance: { theme: 'dark', language: 'zh-CN', fontSize: 'large', density: 'compact', accentColor: null, cardOpacity: 76 }, ocr: { language: 'en' } }),
        uiLanguage: () => 'en-US',
        activeTab: async (): Promise<RegionCaptureTab | undefined> => TAB,
        capture: async (windowId) => { calls.push(`capture:${windowId}`); return JPEG },
        mount: async (tabId, session) => { mounted.push({ tabId, session }) },
        readImageRect: async (tabId, srcUrl) => { calls.push(`rect:${tabId}:${srcUrl}`); return { x: 10, y: 20, width: 300, height: 200, viewportWidth: 1000, viewportHeight: 600 } },
        openPanel: async (windowId) => { calls.push(`open:${windowId}`) },
        enqueueHandoff: async (windowId, value) => { handoffs.push({ windowId, snapshot: value }) },
        createId: () => `s${++ids}`,
        log: (event) => events.push(event),
        ...overrides,
    }
    return { handler: createRegionCaptureHandler(deps), events, calls, mounted, handoffs }
}

const payload = async (response: Promise<RuntimeResponseV1>) => {
    const value = await response
    if (value.type !== 'region-capture.session') throw new Error(`Unexpected ${value.type}`)
    return value.payload
}

const reason = async (promise: Promise<unknown>): Promise<string | undefined> => {
    try {
        await promise
    } catch (error) {
        expect(error).toBeInstanceOf(TranslationError)
        return (error as TranslationError).reason
    }
    return undefined
}

afterEach(() => { vi.useRealTimers() })

describe('area capture sessions', () => {
    it('only captures ordinary web pages of a real tab', async () => {
        expect(['https://a.example/', 'http://localhost:3000/x'].every(isCapturablePage)).toBe(true)
        expect(['chrome://extensions/', 'file:///tmp/a.html', 'chrome-extension://abc/options.html', 'about:blank', 'not a url', undefined].some(isCapturablePage)).toBe(false)
        const { handler, calls, mounted } = setup()
        for (const tab of [undefined, { ...TAB, id: -1 }, { ...TAB, windowId: undefined }, { ...TAB, url: 'chrome://newtab/' }]) {
            expect(await reason(handler.begin({ tab, mode: 'card' }))).toBe('capture-unsupported')
        }
        // The context menu's page URL stands in when the tab object carries none.
        await handler.begin({ tab: { id: 4, windowId: 2 }, pageUrl: 'https://example.com/', mode: 'card' })
        expect(calls).toEqual(['capture:2'])
        expect(mounted).toEqual([{ tabId: 4, session: 's1' }])
    })

    it('hands the capture and the global look to the overlay once', async () => {
        const { handler, events } = setup()
        await handler.begin({ tab: TAB, mode: 'card' })
        expect(await handler.claim('s1', 4)).toEqual({ version: 1, type: 'region-capture.session', payload: {
            mode: 'card', image: JPEG, theme: 'dark', locale: 'zh-CN', appearance: { fontSize: 'large', density: 'compact', accentColor: null, cardOpacity: 76 }, ocr: { language: 'en' },
        } })
        expect(await reason(handler.claim('s1', 4))).toBe('capture-expired')
        expect(events).toEqual([{ dev: true, event: 'region-capture.mounted', detail: 'card' }])
        expect(JSON.stringify(events)).not.toContain('base64')
    })

    it('refuses another tab or session id and drops unclaimed captures after the time limit', async () => {
        vi.useFakeTimers()
        let active = TAB
        const { handler, events } = setup({ activeTab: async () => active })
        await handler.begin({ tab: TAB, mode: 'card' })
        expect(await reason(handler.claim('s1', 5))).toBe('capture-expired')
        expect(await reason(handler.claim('other', 4))).toBe('capture-expired')
        vi.advanceTimersByTime(REGION_SESSION_TTL_MS - 1)
        active = { ...TAB, id: 6 }
        await handler.begin({ tab: active, mode: 'card' })
        vi.advanceTimersByTime(1)
        expect(await reason(handler.claim('s1', 4))).toBe('capture-expired')
        expect(events.filter((event) => event.event === 'region-capture.expired')).toHaveLength(1)
        expect((await handler.claim('s2', 6)).type).toBe('region-capture.session')
    })

    it('lets the newest request for a tab win', async () => {
        const first = deferred<string>()
        let captures = 0
        const { handler, mounted } = setup({ capture: () => ++captures === 1 ? first.promise : Promise.resolve(JPEG) })
        const older = handler.begin({ tab: TAB, mode: 'card' })
        await handler.begin({ tab: TAB, mode: 'workbench' })
        first.resolve(JPEG)
        expect(await reason(older)).toBe('capture-failed')
        expect(mounted).toEqual([{ tabId: 4, session: 's1' }])
        expect(await payload(handler.claim('s1', 4))).toMatchObject({ mode: 'workbench' })
    })

    it('a new request replaces an unclaimed capture of the same tab', async () => {
        const { handler } = setup()
        await handler.begin({ tab: TAB, mode: 'card' })
        await handler.begin({ tab: TAB, mode: 'card' })
        expect(await reason(handler.claim('s1', 4))).toBe('capture-expired')
        expect((await handler.claim('s2', 4)).type).toBe('region-capture.session')
    })

    it('cleans up after capture, picture, tab switch and mount failures', async () => {
        const failing = setup({ capture: async () => { throw new Error('MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND') } })
        expect(await reason(failing.handler.begin({ tab: TAB, mode: 'card' }))).toBe('capture-failed')
        const png = setup({ capture: async () => 'data:image/png;base64,/9j/' })
        expect(await reason(png.handler.begin({ tab: TAB, mode: 'card' }))).toBe('capture-failed')
        const switched = setup({ activeTab: async () => ({ ...TAB, id: 9 }) })
        expect(await reason(switched.handler.begin({ tab: TAB, mode: 'card' }))).toBe('capture-failed')
        expect(switched.mounted).toEqual([])
        const blocked = setup({ mount: async () => { throw new Error('Cannot access contents of the page') } })
        expect(await reason(blocked.handler.begin({ tab: TAB, mode: 'card' }))).toBe('capture-unsupported')
        expect(await reason(blocked.handler.claim('s1', 4))).toBe('capture-expired')
        expect(blocked.events).toEqual([])
    })

    it('locates a right-clicked image in the top frame only', async () => {
        const top = setup()
        await top.handler.begin({ tab: TAB, mode: 'card', image: { srcUrl: 'https://example.com/a.png', frameId: 0 } })
        expect(top.calls).toEqual(['capture:2', 'rect:4:https://example.com/a.png'])
        expect(await payload(top.handler.claim('s1', 4))).toMatchObject({ imageRect: { x: 10, y: 20, width: 300, height: 200, viewportWidth: 1000, viewportHeight: 600 } })
        const child = setup()
        await child.handler.begin({ tab: TAB, mode: 'card', image: { srcUrl: 'https://example.com/a.png', frameId: 3 } })
        expect(child.calls).toEqual(['capture:2'])
        const broken = setup({ readImageRect: async () => ({ x: Number.NaN, y: 0, width: 1, height: 1, viewportWidth: 10, viewportHeight: 10 }) })
        await broken.handler.begin({ tab: TAB, mode: 'card', image: { srcUrl: 'https://example.com/a.png', frameId: 0 } })
        expect(await payload(broken.handler.claim('s1', 4))).not.toHaveProperty('imageRect')
        const failed = setup({ readImageRect: async () => { throw new Error('no access') } })
        await failed.handler.begin({ tab: TAB, mode: 'card', image: { srcUrl: 'https://example.com/a.png', frameId: 0 } })
        expect(await payload(failed.handler.claim('s1', 4))).not.toHaveProperty('imageRect')
    })

    it('falls back to the browser language and default look when settings cannot be read', async () => {
        const { handler } = setup({ settings: { load: async () => { throw new Error('storage') } }, uiLanguage: () => 'zh-CN' })
        await handler.begin({ tab: TAB, mode: 'card' })
        expect(await payload(handler.claim('s1', 4))).toMatchObject({ theme: 'system', locale: 'zh-CN', ocr: { language: 'zh-Hans+en' }, appearance: { fontSize: 'default', density: 'comfortable', accentColor: null } })
    })
})

describe('side panel start and handoff', () => {
    it('starts in workbench mode on the window\'s active web page', async () => {
        const { handler, mounted } = setup()
        expect(await handler.start(2)).toEqual({ version: 1, type: 'ok' })
        expect(mounted).toEqual([{ tabId: 4, session: 's1' }])
        expect(await payload(handler.claim('s1', 4))).toMatchObject({ mode: 'workbench' })
        const browserPage = setup({ activeTab: async () => ({ id: 4, windowId: 2, url: 'chrome://settings/' }) })
        expect(await reason(browserPage.handler.start(2))).toBe('capture-unsupported')
        const otherWindow = setup({ activeTab: async () => ({ ...TAB, windowId: 3 }) })
        expect(await reason(otherWindow.handler.start(2))).toBe('capture-unsupported')
        const none = setup({ activeTab: async () => { throw new Error('No window') } })
        expect(await reason(none.handler.start(2))).toBe('capture-unsupported')
    })

    it('opens the side panel synchronously for card handoffs and never for panel-started ones', async () => {
        const { handler, calls, handoffs } = setup()
        const pending = handler.handoff(snapshot, 2, true)
        expect(calls).toEqual(['open:2'])
        expect(await pending).toEqual({ version: 1, type: 'ok' })
        expect(await handler.handoff(snapshot, 2, false)).toEqual({ version: 1, type: 'ok' })
        expect(calls).toEqual(['open:2'])
        expect(handoffs).toEqual([{ windowId: 2, snapshot }, { windowId: 2, snapshot }])
    })

    it('reports panel and queue failures without queueing behind a failed open', async () => {
        const thrown = setup({ openPanel: () => { throw new Error('gesture') } })
        expect(await reason(thrown.handler.handoff(snapshot, 2, true))).toBe('panel-open-failed')
        const rejected = setup({ openPanel: async () => { throw new Error('gesture') } })
        expect(await reason(rejected.handler.handoff(snapshot, 2, true))).toBe('handoff-failed')
        expect(rejected.handoffs).toEqual([])
        const queue = setup({ enqueueHandoff: async () => { throw new Error('storage') } })
        expect(await reason(queue.handler.handoff(snapshot, 2, false))).toBe('handoff-failed')
    })
})
