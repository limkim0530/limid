import { countCodePoints, MAX_TRANSLATION_TEXT_CODE_POINTS, type Locale, type WorkbenchSnapshot } from '@limid/contracts'
import { resolveFrameSiteOverrides } from '@limid/core/sites'
import { workerMessages } from '../i18n/messages/worker'
import { createTranslator } from '../i18n/translator'
import { SettingsConflictError, type SettingsRepository } from '../platform/chrome/storage/chrome-settings-repository'
import type { DiagnosticLogger } from './diagnostics'
import { KernelUnavailable, type KernelClient } from './kernel-client'
import type { FrameContextReader, PageFrameContext } from '../platform/chrome/frames/chrome-frame-context'
import type { RegionCaptureEntry } from './region-capture-handler'

/** Stable menu item ids; `onClicked` ignores anything else. */
export const TRANSLATE_SELECTION_MENU_ID = 'limid.translate-selection'
export const CAPTURE_REGION_MENU_ID = 'limid.capture-region'
export const CAPTURE_IMAGE_MENU_ID = 'limid.capture-image'
export const PAUSE_SELECTION_MENU_ID = 'limid.pause-selection'

/** Contexts we register for; every member is a valid `chrome.contextMenus.ContextType`. */
export type MenuContext = 'selection' | 'page' | 'frame' | 'link' | 'editable' | 'image' | 'video' | 'audio'

/**
 * Page items deliberately leave out `selection`: Chrome folds several visible items of one extension into a
 * parent menu, which would push "Translate with Limid" one level down whenever text is selected.
 * They only appear on http(s) pages, the only ones area capture and site rules cover.
 */
export const PAGE_MENU_CONTEXTS: readonly [MenuContext, ...MenuContext[]] = ['page', 'frame', 'link', 'editable', 'image', 'video', 'audio']
/** "Recognize text in area" everywhere on a page except images, which get "Recognize text in image". */
export const CAPTURE_REGION_MENU_CONTEXTS: readonly [MenuContext, ...MenuContext[]] = ['page', 'frame', 'link', 'editable', 'video', 'audio']
export const PAGE_MENU_URL_PATTERNS: readonly string[] = ['http://*/*', 'https://*/*']

/** Structural subset of `chrome.contextMenus` we register through. */
export interface ContextMenuApi {
    removeAll(): Promise<void>
    create(properties: { id: string; title: string; visible: boolean; contexts: [MenuContext, ...MenuContext[]]; documentUrlPatterns?: string[] }): unknown
    update(id: string, properties: { title: string; visible: boolean }): unknown
}

/** What the menu depends on; all of it comes from the settings. Hidden items stay registered, and Chrome leaves out the parent menu of the extension with them. */
export interface MenuState { locale: Locale; paused: boolean; visible: boolean }

/**
 * Menu titles in the interface language; the worker's only user-visible copy. The pause item names what a
 * click does: one checkbox would make Chrome reserve a blank check column for every item.
 */
export function contextMenuTitles({ locale, paused }: Omit<MenuState, 'visible'>): { translate: string; captureRegion: string; captureImage: string; pause: string } {
    const translator = createTranslator(locale, workerMessages)
    return { translate: translator.t('menu.translate'), captureRegion: translator.t('menu.captureRegion'), captureImage: translator.t('menu.captureImage'), pause: translator.t(paused ? 'menu.resume' : 'menu.pause') }
}

/** Structural subsets of `chrome.contextMenus.OnClickData` and `chrome.tabs.Tab`. */
export interface MenuClickInfo {
    menuItemId: string | number
    selectionText?: string | undefined
    /** Chrome supplies the clicked frame identity and its current URL. */
    frameId?: number | undefined
    frameUrl?: string | undefined
    /** URL of the page the menu was opened on; available without the `tabs` permission. */
    pageUrl?: string | undefined
    /** Address of the right-clicked image. */
    srcUrl?: string | undefined
}

export interface MenuClickTab {
    id?: number | undefined
    windowId?: number | undefined
    url?: string | undefined
}

/** Whitespace-insensitive comparison: Chrome collapses runs of whitespace and newlines in `selectionText`. */
export function collapseWhitespace(text: string): string {
    return text.replace(/\s+/g, ' ').trim()
}

/** Idempotent: safe to run on every `onInstalled` (including updates) and `onStartup`, where the browser language may have changed. */
export async function registerContextMenu(menus: ContextMenuApi, state: MenuState): Promise<void> {
    const titles = contextMenuTitles(state), { visible } = state
    await menus.removeAll()
    menus.create({ id: TRANSLATE_SELECTION_MENU_ID, title: titles.translate, visible, contexts: ['selection'] })
    menus.create({ id: CAPTURE_REGION_MENU_ID, title: titles.captureRegion, visible, contexts: [...CAPTURE_REGION_MENU_CONTEXTS], documentUrlPatterns: [...PAGE_MENU_URL_PATTERNS] })
    menus.create({ id: CAPTURE_IMAGE_MENU_ID, title: titles.captureImage, visible, contexts: ['image'], documentUrlPatterns: [...PAGE_MENU_URL_PATTERNS] })
    menus.create({ id: PAUSE_SELECTION_MENU_ID, title: titles.pause, visible, contexts: [...PAGE_MENU_CONTEXTS], documentUrlPatterns: [...PAGE_MENU_URL_PATTERNS] })
}

/** Change the existing items after the interface language, the pause state or their visibility changed; no re-registration. */
export function updateContextMenu(menus: Pick<ContextMenuApi, 'update'>, state: MenuState): void {
    const titles = contextMenuTitles(state), { visible } = state
    menus.update(TRANSLATE_SELECTION_MENU_ID, { title: titles.translate, visible })
    menus.update(CAPTURE_REGION_MENU_ID, { title: titles.captureRegion, visible })
    menus.update(CAPTURE_IMAGE_MENU_ID, { title: titles.captureImage, visible })
    menus.update(PAUSE_SELECTION_MENU_ID, { title: titles.pause, visible })
}

/** Trim and cap the selection to the workspace limit; returns undefined for empty selections. */
export function normalizeSelection(text: string | undefined): { text: string; truncated: boolean } | undefined {
    const trimmed = (text ?? '').trim()
    if (!trimmed) return undefined
    if (countCodePoints(trimmed) <= MAX_TRANSLATION_TEXT_CODE_POINTS) return { text: trimmed, truncated: false }
    return { text: Array.from(trimmed).slice(0, MAX_TRANSLATION_TEXT_CODE_POINTS).join(''), truncated: true }
}

/**
 * A page can hang after its menu opened, and Chrome reports nothing until the page runs again. The side panel is already
 * open and empty by then, so the task goes on with Chrome's own text, which only lacks the line breaks.
 */
export const PRECISE_SELECTION_WAIT_MS = 3_000

export function createContextMenuClickHandler(deps: {
    settings: SettingsRepository
    frames: FrameContextReader
    openPanel: (windowId: number) => Promise<void>
    enqueueHandoff: (windowId: number, snapshot: WorkbenchSnapshot) => Promise<void>
    log: DiagnosticLogger
    /** Precise (line-break preserving) selection from the page's kernel; optional for tests. */
    kernel?: Pick<KernelClient, 'requestSelection'>
    /** Brings the items in line with the saved state, also when a save fails. */
    syncMenu?: () => Promise<void>
    /** Area recognition entries; ignores site rules and the global pause. */
    captureRegion?: (entry: RegionCaptureEntry) => Promise<void>
}) {
    /**
     * Asks the kernel for the live selection and adopts it only when it matches
     * `selectionText` modulo whitespace. Every failure path falls back to the
     * collapsed text and records a reason without the text.
     */
    const preciseSelection = async (info: MenuClickInfo, context: PageFrameContext | undefined, fallback: { text: string; truncated: boolean }): Promise<{ text: string; truncated: boolean }> => {
        if (!deps.kernel || !context) {
            if (import.meta.env.DEV) deps.log({ dev: true, event: 'contextmenu.precise-fallback', detail: 'frame-context-unavailable' })
            return fallback
        }
        let timer: ReturnType<typeof setTimeout> | undefined
        try {
            const reply = await Promise.race([
                deps.kernel.requestSelection(context.target),
                new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), PRECISE_SELECTION_WAIT_MS) }),
            ])
            if (!reply) {
                if (import.meta.env.DEV) deps.log({ dev: true, event: 'contextmenu.precise-fallback', detail: 'no-answer' })
                return fallback
            }
            if (reply.text === undefined || collapseWhitespace(reply.text) !== collapseWhitespace(info.selectionText ?? '')) {
                if (import.meta.env.DEV) deps.log({ dev: true, event: 'contextmenu.precise-fallback', detail: 'mismatch' })
                return fallback
            }
            if (import.meta.env.DEV) deps.log({ dev: true, event: 'contextmenu.precise' })
            const precise = normalizeSelection(reply.text)
            if (!precise) return fallback
            return { text: precise.text, truncated: precise.truncated || reply.truncated }
        } catch (error) {
            if (import.meta.env.DEV) deps.log({ dev: true, event: 'contextmenu.precise-fallback', detail: error instanceof KernelUnavailable ? error.reason : 'unknown' })
            return fallback
        } finally { clearTimeout(timer) }
    }
    /**
     * Returns undefined when the click is ignored, otherwise a promise that
     * settles once the pending snapshot is stored. `openPanel` is invoked
     * synchronously so it stays inside the user-gesture chain of the click;
     * if it fails the snapshot is still queued for the next panel open.
     */
    return (info: MenuClickInfo, tab: MenuClickTab | undefined): Promise<void> | undefined => {
        if (info.menuItemId === CAPTURE_REGION_MENU_ID || info.menuItemId === CAPTURE_IMAGE_MENU_ID) {
            if (!deps.captureRegion) return undefined
            const image = info.menuItemId === CAPTURE_IMAGE_MENU_ID && info.srcUrl ? { srcUrl: info.srcUrl, frameId: info.frameId ?? 0 } : undefined
            return deps.captureRegion({ tab, pageUrl: info.pageUrl, mode: 'card', ...(image ? { image } : {}) }).catch((error: unknown) => {
                deps.log({ event: 'region-capture.failed', detail: typeof (error as { reason?: unknown })?.reason === 'string' ? (error as { reason: string }).reason : 'unknown' })
            })
        }
        if (info.menuItemId === PAUSE_SELECTION_MENU_ID) {
            const pause = async (): Promise<void> => {
                // The click means the opposite of what was saved then; a retry after a conflict keeps that target.
                let target: boolean | undefined
                for (let attempt = 0; ; attempt++) {
                    const current = await deps.settings.load()
                    const paused = target ??= !current.sites.paused
                    if (current.sites.paused === paused) return
                    try { await deps.settings.save({ ...current, sites: { ...current.sites, paused } }); return }
                    catch (error) { if (!(error instanceof SettingsConflictError) || attempt > 0) throw error }
                }
            }
            return pause().catch(() => { deps.log({ event: 'site-policy.pause-failed' }) })
                .then(() => deps.syncMenu?.()).catch(() => { if (import.meta.env.DEV) deps.log({ dev: true, event: 'contextmenu.sync-failed' }) })
        }
        if (info.menuItemId !== TRANSLATE_SELECTION_MENU_ID) return undefined
        const windowId = tab?.windowId
        if (windowId === undefined || windowId < 0) return undefined
        const selection = normalizeSelection(info.selectionText)
        if (!selection) return undefined

        let opened: Promise<void>
        try {
            opened = deps.openPanel(windowId)
        } catch {
            opened = Promise.reject(new Error('open threw'))
        }
        const openResult = opened.then(
            () => { if (import.meta.env.DEV) deps.log({ dev: true, event: 'contextmenu.opened' }) },
            () => deps.log({ event: 'contextmenu.open-failed' }),
        )
        return openResult.then(async () => {
            const frameId = info.frameId ?? 0
            const context = tab?.id !== undefined && Number.isInteger(tab.id) && tab.id >= 0 && Number.isInteger(frameId) && frameId >= 0
                ? await deps.frames.resolveTarget({ tabId: tab.id, frameId }, frameId === 0 ? info.pageUrl : info.frameUrl) : undefined
            const precise = await preciseSelection(info, context, selection)
            if (precise.truncated) if (import.meta.env.DEV) deps.log({ dev: true, event: 'contextmenu.truncated' })
            const settings = await deps.settings.load()
            const override = resolveFrameSiteOverrides(context?.policyUrls ?? [], settings.sites.overrides, settings.actions.map(action => action.id))
            await deps.enqueueHandoff(windowId, {
                text: precise.text,
                sourceLanguage: override.sourceLanguage ?? settings.translation.sourceLanguage,
                targetLanguage: override.targetLanguage ?? settings.translation.targetLanguage,
                ...((override.targetLanguage ?? settings.translation.targetLanguage) === 'auto' ? { autoTargets: { ...settings.translation.autoTargets } } : {}),
                // Sent even when that target was deleted: the side panel then says which model it uses instead.
                ...override.model,
                actionId: 'translate',
                result: '',
                outputRenderingFormat: 'inherit',
                status: 'idle',
            })
        }).catch((error: unknown) => {
            deps.log({ event: 'contextmenu.enqueue-failed', detail: error instanceof Error ? error.name : 'unknown' })
        })
    }
}
