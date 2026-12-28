import { defaultOcrSettings, MAX_REGION_IMAGE_LENGTH, projectRecognition, type RuntimeResponseV1, type WorkbenchSnapshot } from '@limid/contracts'
import { TranslationError } from '@limid/core'
import { resolveLocale } from '../i18n/locale'
import type { SettingsRepository } from '../platform/chrome/storage/chrome-settings-repository'
import type { DiagnosticLogger } from './diagnostics'
import type { RegionCaptureRequests } from './runtime-request-handler'

/** An unclaimed frozen capture is dropped after this long. */
export const REGION_SESSION_TTL_MS = 10_000

export type RegionCaptureMode = 'card' | 'workbench'

/** Right-clicked image in CSS pixels of the visible viewport. */
export interface RegionImageRect {
    x: number
    y: number
    width: number
    height: number
    viewportWidth: number
    viewportHeight: number
}

/** Structural subset of `chrome.tabs.Tab`; `url` is readable through resident host access. */
export interface RegionCaptureTab {
    id?: number | undefined
    windowId?: number | undefined
    url?: string | undefined
}

export interface RegionCaptureEntry {
    tab: RegionCaptureTab | undefined
    /** Context menus report the top page URL even when the tab object omits it. */
    pageUrl?: string | undefined
    mode: RegionCaptureMode
    /** Image context menu: locate this image in the top frame and recognize it at once. */
    image?: { srcUrl: string; frameId: number } | undefined
}

export interface RegionCaptureDeps {
    settings: Pick<SettingsRepository, 'load'>
    uiLanguage(): string
    /** The single active tab of a window (`tabs.query`). */
    activeTab(windowId: number): Promise<RegionCaptureTab | undefined>
    /** `tabs.captureVisibleTab(windowId, { format: 'png' })`. */
    capture(windowId: number): Promise<string>
    /** Injects the overlay mount function into the tab's top frame. */
    mount(tabId: number, session: string): Promise<void>
    readImageRect(tabId: number, srcUrl: string): Promise<RegionImageRect | undefined>
    openPanel(windowId: number): Promise<void>
    enqueueHandoff(windowId: number, snapshot: WorkbenchSnapshot): Promise<void>
    createId(): string
    log: DiagnosticLogger
    ttlMs?: number
}

interface Session {
    id: string
    mode: RegionCaptureMode
    image: string
    imageRect: RegionImageRect | undefined
    timer: ReturnType<typeof setTimeout>
}

const unsupported = (): TranslationError => new TranslationError('UNKNOWN', 'This page cannot be captured.', { reason: 'capture-unsupported', retryable: false })
const failed = (): TranslationError => new TranslationError('UNKNOWN', 'Could not capture this page.', { reason: 'capture-failed', retryable: true })
const expired = (): TranslationError => new TranslationError('UNKNOWN', 'This capture expired.', { reason: 'capture-expired', retryable: false })

function isId(value: unknown): value is number {
    return typeof value === 'number' && Number.isInteger(value) && value >= 0
}

/** Area capture is offered on ordinary web pages only; extension, browser and file pages are refused. */
export function isCapturablePage(url: string | undefined): boolean {
    if (!url) return false
    try {
        const protocol = new URL(url).protocol
        return protocol === 'https:' || protocol === 'http:'
    } catch {
        return false
    }
}

function isJpeg(image: unknown): image is string {
    return typeof image === 'string' && image.startsWith('data:image/jpeg;base64,') && image.length <= MAX_REGION_IMAGE_LENGTH
}

function finiteRect(rect: RegionImageRect | undefined): RegionImageRect | undefined {
    if (!rect) return undefined
    const values = [rect.x, rect.y, rect.width, rect.height, rect.viewportWidth, rect.viewportHeight]
    if (!values.every(Number.isFinite) || rect.width <= 0 || rect.height <= 0 || rect.viewportWidth <= 0 || rect.viewportHeight <= 0) return undefined
    return { x: rect.x, y: rect.y, width: rect.width, height: rect.height, viewportWidth: rect.viewportWidth, viewportHeight: rect.viewportHeight }
}

/**
 * Worker-side area recognition: one frozen capture per tab, handed to the overlay page exactly once.
 * Site rules and the global pause do not apply to these explicit requests. The image never reaches
 * the page, a content script, a log or storage.
 */
export function createRegionCaptureHandler(deps: RegionCaptureDeps): RegionCaptureRequests & { begin: (entry: RegionCaptureEntry) => Promise<void> } {
    const sessions = new Map<number, Session>()
    const pending = new Map<number, object>()
    const drop = (tabId: number): void => {
        const session = sessions.get(tabId)
        if (!session) return
        clearTimeout(session.timer)
        sessions.delete(tabId)
    }

    const begin = async (entry: RegionCaptureEntry): Promise<void> => {
        const tabId = entry.tab?.id, windowId = entry.tab?.windowId
        if (!isId(tabId) || !isId(windowId) || !isCapturablePage(entry.tab?.url ?? entry.pageUrl)) throw unsupported()
        // The newest request for a tab replaces any older capture or pending attempt.
        const token = {}
        pending.set(tabId, token)
        drop(tabId)
        const current = (): boolean => pending.get(tabId) === token
        try {
            let image: string
            try { image = await deps.capture(windowId) } catch { throw failed() }
            if (!current()) throw failed()
            if (!isJpeg(image)) throw failed()
            // The picture belongs to whichever tab was visible; refuse if the user switched meanwhile.
            const active = await deps.activeTab(windowId)
            if (!current() || active?.id !== tabId) throw failed()
            const imageRect = entry.image?.frameId === 0
                ? finiteRect(await deps.readImageRect(tabId, entry.image.srcUrl).catch(() => undefined)) : undefined
            if (!current()) throw failed()
            const id = deps.createId()
            const session: Session = { id, mode: entry.mode, image, imageRect, timer: setTimeout(() => {
                if (sessions.get(tabId) !== session) return
                sessions.delete(tabId)
                deps.log({ event: 'region-capture.expired' })
            }, deps.ttlMs ?? REGION_SESSION_TTL_MS) }
            sessions.set(tabId, session)
            try {
                await deps.mount(tabId, id)
            } catch {
                if (sessions.get(tabId) === session) drop(tabId)
                throw unsupported()
            }
            if (import.meta.env.DEV) deps.log({ dev: true, event: 'region-capture.mounted', detail: entry.mode })
        } finally {
            if (current()) pending.delete(tabId)
        }
    }

    return {
        begin,
        async start(windowId) {
            const tab = await deps.activeTab(windowId).catch(() => undefined)
            if (tab?.windowId !== windowId) throw unsupported()
            await begin({ tab, mode: 'workbench' })
            return { version: 1, type: 'ok' }
        },
        async claim(id, tabId): Promise<RuntimeResponseV1> {
            const session = sessions.get(tabId)
            if (session?.id !== id) throw expired()
            drop(tabId)
            const settings = await deps.settings.load().catch(() => undefined)
            const appearance = settings?.appearance
            return { version: 1, type: 'region-capture.session', payload: {
                mode: session.mode,
                image: session.image,
                ...(session.imageRect ? { imageRect: session.imageRect } : {}),
                theme: appearance?.theme ?? 'system',
                locale: resolveLocale(appearance?.language ?? 'auto', deps.uiLanguage()),
                appearance: { fontSize: appearance?.fontSize ?? 'default', density: appearance?.density ?? 'comfortable', accentColor: appearance?.accentColor ?? null },
                ocr: settings ? projectRecognition(settings) : defaultOcrSettings(),
            } }
        },
        handoff(snapshot, windowId, openPanel) {
            let opened: Promise<void>
            try {
                // Synchronous, inside the overlay click's user gesture; a panel-started capture finds the panel open already.
                opened = openPanel ? deps.openPanel(windowId) : Promise.resolve()
            } catch {
                return Promise.reject(new TranslationError('UNKNOWN', 'Could not open the side panel.', { reason: 'panel-open-failed' }))
            }
            return opened
                .then(() => deps.enqueueHandoff(windowId, snapshot))
                .then((): RuntimeResponseV1 => ({ version: 1, type: 'ok' }))
                .catch((error: unknown) => {
                    throw error instanceof TranslationError ? error : new TranslationError('UNKNOWN', 'Could not transfer this task.', { reason: 'handoff-failed' })
                })
        },
    }
}
