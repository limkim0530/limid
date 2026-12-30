import { contentSender, fakeFrameContext } from '../test-utils/frames'
import { MAX_TRANSLATION_TEXT_CODE_POINTS, workbenchSessionKey } from '@limid/contracts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SettingsConflictError, type SettingsRepository } from '../platform/chrome/storage/chrome-settings-repository'
import { fakeStorageArea, memorySettings, TEST_SETTINGS } from '../test-utils/fakes'
import type { DiagnosticEvent } from './diagnostics'
import { CAPTURE_IMAGE_MENU_ID, CAPTURE_REGION_MENU_CONTEXTS, CAPTURE_REGION_MENU_ID, collapseWhitespace, createContextMenuClickHandler, normalizeSelection, PAGE_MENU_CONTEXTS, PAUSE_SELECTION_MENU_ID, PRECISE_SELECTION_WAIT_MS, registerContextMenu, updateContextMenu, TRANSLATE_SELECTION_MENU_ID } from './context-menu-handler'
import type { RegionCaptureEntry } from './region-capture-handler'
import { KernelUnavailable, type KernelClient } from './kernel-client'
import { createWorkbenchHandler } from './workbench-handler'

function setup(openPanel: (windowId: number) => Promise<void> = async () => undefined, kernel?: Pick<KernelClient, 'requestSelection'>) {
    const session = fakeStorageArea()
    const events: DiagnosticEvent[] = []
    const settings = memorySettings({ ...TEST_SETTINGS, translation: { autoTargets: { first: 'zh-Hans', second: 'en' }, sourceLanguage: 'en', targetLanguage: 'ja' } })
    const workbench = createWorkbenchHandler({ frames: fakeFrameContext(), extensionId: 'extension', settings, session, openPanel, createId: () => 'h1', now: () => 100 })
    const onClick = createContextMenuClickHandler({ frames: fakeFrameContext(), settings, openPanel, enqueueHandoff: workbench.enqueueHandoff, log: (event) => events.push(event), ...(kernel ? { kernel } : {}) })
    return { session, events, onClick, workbench }
}

const kernelWith = (reply: () => Promise<{ text?: string; truncated: boolean }>): Pick<KernelClient, 'requestSelection'> & { calls: number[] } => {
    const calls: number[] = []
    return { calls, requestSelection: async (target) => { calls.push(target.tabId); return reply() } }
}

/** A page that answers only when the test says so. */
function heldReply() {
    let resolve!: (reply: { text?: string; truncated: boolean }) => void
    const promise = new Promise<{ text?: string; truncated: boolean }>(done => { resolve = done })
    return { promise, resolve }
}

const click = { menuItemId: TRANSLATE_SELECTION_MENU_ID, selectionText: '  Hello world  ' }

describe('context menu registration', () => {
    it('removes existing items before creating the selection, area, image and pause items', async () => {
        const calls: string[] = []
        await registerContextMenu({
            removeAll: async () => { calls.push('removeAll') },
            create: (properties) => { calls.push(`create:${properties.id}:${properties.contexts.join(',')}:${(properties.documentUrlPatterns ?? []).join(',')}`) },
            update: () => { calls.push('update') },
        }, { locale: 'en', paused: false, visible: true })
        expect(calls).toEqual([
            'removeAll',
            `create:${TRANSLATE_SELECTION_MENU_ID}:selection:`,
            `create:${CAPTURE_REGION_MENU_ID}:page,frame,link,editable,video,audio:http://*/*,https://*/*`,
            `create:${CAPTURE_IMAGE_MENU_ID}:image:http://*/*,https://*/*`,
            `create:${PAUSE_SELECTION_MENU_ID}:${PAGE_MENU_CONTEXTS.join(',')}:http://*/*,https://*/*`,
        ])
        // Never `selection`: Chrome would fold the visible items into a parent menu.
        for (const contexts of [PAGE_MENU_CONTEXTS, CAPTURE_REGION_MENU_CONTEXTS]) expect(contexts).not.toContain('selection')
        expect(CAPTURE_REGION_MENU_CONTEXTS).not.toContain('image')
    })

    it('titles the items from the interface language and the pause state and can retitle them in place', async () => {
        const titles: Record<string, string> = {}
        const menus = { removeAll: async () => undefined, create: (properties: { id: string; title: string }) => { titles[properties.id] = properties.title }, update: (id: string, properties: { title: string }) => { titles[id] = properties.title } }
        await registerContextMenu(menus, { locale: 'en', paused: false, visible: true })
        expect(titles).toEqual({ [TRANSLATE_SELECTION_MENU_ID]: 'Translate with Limid', [CAPTURE_REGION_MENU_ID]: 'Recognize text in area', [CAPTURE_IMAGE_MENU_ID]: 'Recognize text in image', [PAUSE_SELECTION_MENU_ID]: 'Pause selection translation' })
        updateContextMenu(menus, { locale: 'en', paused: true, visible: true })
        expect(titles[PAUSE_SELECTION_MENU_ID]).toBe('Resume selection translation')
        updateContextMenu(menus, { locale: 'zh-CN', paused: false, visible: true })
        expect(titles).toEqual({ [TRANSLATE_SELECTION_MENU_ID]: '用 Limid 翻译', [CAPTURE_REGION_MENU_ID]: '识别区域文字', [CAPTURE_IMAGE_MENU_ID]: '识别图片文字', [PAUSE_SELECTION_MENU_ID]: '暂停划词翻译' })
        await registerContextMenu(menus, { locale: 'zh-CN', paused: true, visible: true })
        expect(titles[TRANSLATE_SELECTION_MENU_ID]).toBe('用 Limid 翻译')
        expect(titles[PAUSE_SELECTION_MENU_ID]).toBe('开启划词翻译')
    })

    it('hides and shows all items in place, and can register them hidden', async () => {
        const items = new Map<string, boolean>()
        const removeAll = vi.fn(async () => { items.clear() })
        const menus = { removeAll, create: (properties: { id: string; visible: boolean }) => { items.set(properties.id, properties.visible) }, update: (id: string, properties: { visible: boolean }) => { items.set(id, properties.visible) } }
        const all = (visible: boolean) => new Map([TRANSLATE_SELECTION_MENU_ID, CAPTURE_REGION_MENU_ID, CAPTURE_IMAGE_MENU_ID, PAUSE_SELECTION_MENU_ID].map((id) => [id, visible]))
        await registerContextMenu(menus, { locale: 'en', paused: false, visible: true })
        expect(items).toEqual(all(true))
        updateContextMenu(menus, { locale: 'en', paused: false, visible: false })
        expect(items).toEqual(all(false))
        updateContextMenu(menus, { locale: 'en', paused: false, visible: true })
        expect(items).toEqual(all(true))
        expect(removeAll).toHaveBeenCalledOnce()
        await registerContextMenu(menus, { locale: 'en', paused: false, visible: false })
        expect(items).toEqual(all(false))
    })
})

describe('selection normalization', () => {
    it('trims and rejects empty selections', () => {
        expect(normalizeSelection('   ')).toBeUndefined()
        expect(normalizeSelection(undefined)).toBeUndefined()
        expect(normalizeSelection(' a ')).toEqual({ text: 'a', truncated: false })
    })

    it('caps by code points, not UTF-16 units', () => {
        const emoji = '😀'
        const result = normalizeSelection(emoji.repeat(MAX_TRANSLATION_TEXT_CODE_POINTS + 5))
        expect(result?.truncated).toBe(true)
        expect(Array.from(result?.text ?? '')).toHaveLength(MAX_TRANSLATION_TEXT_CODE_POINTS)
        expect(result?.text.endsWith(emoji)).toBe(true)
    })
})

describe('context menu click', () => {
    it('starts area recognition in card mode, with the image only for the image item, and never opens the panel', async () => {
        const entries: RegionCaptureEntry[] = []
        const events: DiagnosticEvent[] = []
        let opened = 0
        const settings = memorySettings({ ...TEST_SETTINGS, sites: { ...TEST_SETTINGS.sites, paused: true, excluded: ['example.com'] } })
        const onClick = createContextMenuClickHandler({ frames: fakeFrameContext(), settings, openPanel: async () => { opened++ }, enqueueHandoff: async () => undefined,
            log: (event) => events.push(event), captureRegion: async (entry) => { entries.push(entry); if (entry.tab?.id === 9) throw Object.assign(new Error('raw'), { reason: 'capture-failed' }) } })
        const tab = { id: 4, windowId: 7, url: 'https://example.com/a' }
        await onClick({ ...click, menuItemId: CAPTURE_REGION_MENU_ID, pageUrl: 'https://example.com/a', srcUrl: 'https://example.com/x.png' }, tab)
        await onClick({ menuItemId: CAPTURE_IMAGE_MENU_ID, pageUrl: 'https://example.com/a', srcUrl: 'https://example.com/x.png', frameId: 3 }, tab)
        await onClick({ menuItemId: CAPTURE_IMAGE_MENU_ID, pageUrl: 'https://example.com/a' }, tab)
        await onClick({ menuItemId: CAPTURE_REGION_MENU_ID, pageUrl: 'https://example.com/b' }, { id: 9, windowId: 7 })
        expect(entries).toEqual([
            { tab, pageUrl: 'https://example.com/a', mode: 'card' },
            { tab, pageUrl: 'https://example.com/a', mode: 'card', image: { srcUrl: 'https://example.com/x.png', frameId: 3 } },
            { tab, pageUrl: 'https://example.com/a', mode: 'card' },
            { tab: { id: 9, windowId: 7 }, pageUrl: 'https://example.com/b', mode: 'card' },
        ])
        // Disabled and paused sites still accept the explicit request; failures leave only a reason.
        expect(events).toEqual([{ event: 'region-capture.failed', detail: 'capture-failed' }])
        expect(opened).toBe(0)
        expect(createContextMenuClickHandler({ frames: fakeFrameContext(), settings, openPanel: async () => undefined, enqueueHandoff: async () => undefined, log: () => undefined })({ menuItemId: CAPTURE_REGION_MENU_ID }, tab)).toBeUndefined()
    })

    it('ignores the removed site and capture-permission items', () => {
        const { onClick } = setup()
        expect(onClick({ menuItemId: 'limid.disable-site', pageUrl: 'https://example.com/' }, { id: 4, windowId: 7 })).toBeUndefined()
        expect(onClick({ menuItemId: 'limid.allow-capture' }, { id: 4, windowId: 7 })).toBeUndefined()
    })

    it('opens the panel synchronously, then stores an idle snapshot with the configured languages', async () => {
        const opened: number[] = []
        const { onClick, session, events } = setup(async (id) => { opened.push(id) })
        const result = onClick(click, { windowId: 7 })
        expect(opened).toEqual([7])
        await result
        expect(session.data[workbenchSessionKey(7)]).toMatchObject({ pending: { id: 'h1', snapshot: {
            outputRenderingFormat: 'inherit' as const,
            text: 'Hello world', sourceLanguage: 'en', targetLanguage: 'ja', actionId: 'translate', result: '', status: 'idle',
        } } })
        expect(events.map((e) => e.event)).toEqual(['contextmenu.opened', 'contextmenu.precise-fallback'])
        expect(events[1]?.detail).toBe('frame-context-unavailable')
    })

    it('still queues the snapshot when the panel cannot be opened', async () => {
        const { onClick, session, events } = setup(async () => { throw new Error('gesture required') })
        await onClick(click, { windowId: 7 })
        expect(session.data[workbenchSessionKey(7)]).toMatchObject({ pending: { snapshot: { text: 'Hello world' } } })
        expect(events.map((e) => e.event)).toEqual(['contextmenu.open-failed', 'contextmenu.precise-fallback'])
        expect(JSON.stringify(events)).not.toContain('gesture required')
    })

    it('survives a synchronous throw from the platform API', async () => {
        const { onClick, session } = setup(() => { throw new Error('sync') })
        await onClick(click, { windowId: 7 })
        expect(session.data[workbenchSessionKey(7)]).toMatchObject({ pending: { snapshot: { text: 'Hello world' } } })
    })

    it('ignores other menu items, missing windows and empty selections', () => {
        const opened: number[] = []
        const { onClick, session } = setup(async (id) => { opened.push(id) })
        expect(onClick({ ...click, menuItemId: 'other' }, { windowId: 7 })).toBeUndefined()
        expect(onClick(click, undefined)).toBeUndefined()
        expect(onClick(click, { windowId: -1 })).toBeUndefined()
        expect(onClick({ ...click, selectionText: ' \n ' }, { windowId: 7 })).toBeUndefined()
        expect(opened).toEqual([])
        expect(session.data).toEqual({})
    })

    it('truncates oversized selections and records a diagnostic without the text', async () => {
        const { onClick, session, events } = setup()
        await onClick({ ...click, selectionText: 'x'.repeat(MAX_TRANSLATION_TEXT_CODE_POINTS + 1) }, { windowId: 7 })
        const stored = session.data[workbenchSessionKey(7)] as { pending: { snapshot: { text: string } } }
        expect(stored.pending.snapshot.text).toHaveLength(MAX_TRANSLATION_TEXT_CODE_POINTS)
        expect(events.map((e) => e.event)).toContain('contextmenu.truncated')
        expect(JSON.stringify(events)).not.toContain('xxxx')
    })

    it('a menu handoff and a Quick UI handoff share the per-window queue', async () => {
        const { onClick, workbench, session } = setup()
        const content = contentSender('https://example.com', { id: 'extension', tab: { id: 1, windowId: 7 } })
        const snapshot = { outputRenderingFormat: 'inherit' as const, text: 'From card', sourceLanguage: 'auto' as const, targetLanguage: 'ja', result: 'R', status: 'cancelled' as const }
        await Promise.all([
            onClick(click, { windowId: 7 }),
            workbench({ version: 1, type: 'workbench.handoff', payload: snapshot }, content),
        ])
        const stored = session.data[workbenchSessionKey(7)] as { pending: { snapshot: { text: string } }; draft?: unknown }
        expect(['Hello world', 'From card']).toContain(stored.pending.snapshot.text)
        expect(stored.draft).toBeUndefined()
    })
})

describe('precise selection from the kernel', () => {
    afterEach(() => { vi.useRealTimers() })
    const multiline = { menuItemId: TRANSLATE_SELECTION_MENU_ID, selectionText: 'Line one Line two' }
    const storedText = (session: ReturnType<typeof fakeStorageArea>) => (session.data[workbenchSessionKey(7)] as { pending: { snapshot: { text: string } } }).pending.snapshot.text

    it('collapses whitespace for the comparison', () => {
        expect(collapseWhitespace('  Line one\n\n  Line\ttwo ')).toBe('Line one Line two')
    })

    it('adopts the kernel text when it matches modulo whitespace and keeps line breaks', async () => {
        const kernel = kernelWith(async () => ({ text: 'Line one\nLine two', truncated: false }))
        const opened: number[] = []
        const { onClick, session, events } = setup(async (id) => { opened.push(id) }, kernel)
        const result = onClick(multiline, { id: 12, windowId: 7 })
        expect(opened).toEqual([7])
        expect(kernel.calls).toEqual([])
        await result
        expect(kernel.calls).toEqual([12])
        expect(storedText(session)).toBe('Line one\nLine two')
        expect(events.map((e) => e.event)).toEqual(['contextmenu.opened', 'contextmenu.precise'])
        expect(JSON.stringify(events)).not.toContain('Line one')
    })

    it('falls back when the kernel text differs, with a reason and without text', async () => {
        const kernel = kernelWith(async () => ({ text: 'Something else', truncated: false }))
        const { onClick, session, events } = setup(undefined, kernel)
        await onClick(multiline, { id: 12, windowId: 7 })
        expect(storedText(session)).toBe('Line one Line two')
        expect(events.at(-1)).toEqual({ dev: true, event: 'contextmenu.precise-fallback', detail: 'mismatch' })
    })

    it('falls back without asking for absent frame documents or missing tab ids', async () => {
        const kernel = kernelWith(async () => ({ text: 'Line one\nLine two', truncated: false }))
        const { onClick, events } = setup(undefined, kernel)
        await onClick({ ...multiline, frameId: 1 }, { id: 12, windowId: 7 })
        await onClick(multiline, { windowId: 7 })
        expect(kernel.calls).toEqual([])
        expect(events.filter((e) => e.event === 'contextmenu.precise-fallback').map((e) => e.detail)).toEqual(['frame-context-unavailable', 'frame-context-unavailable'])
    })

    it('falls back on a missing receiver and invalid replies', async () => {
        for (const reason of ['no-receiver', 'invalid'] as const) {
            const kernel = kernelWith(async () => { throw new KernelUnavailable(reason) })
            const { onClick, session, events } = setup(undefined, kernel)
            await onClick(multiline, { id: 12, windowId: 7 })
            expect(storedText(session)).toBe('Line one Line two')
            expect(events.at(-1)).toEqual({ dev: true, event: 'contextmenu.precise-fallback', detail: reason })
        }
    })

    it('goes on with the text from Chrome when the page is stuck, and ignores its late answer', async () => {
        vi.useFakeTimers()
        const page = heldReply()
        const kernel = kernelWith(() => page.promise)
        const { onClick, session, events } = setup(undefined, kernel)
        const result = onClick(multiline, { id: 12, windowId: 7 })
        await vi.advanceTimersByTimeAsync(PRECISE_SELECTION_WAIT_MS - 1)
        expect(kernel.calls).toEqual([12])
        expect(session.data).toEqual({})
        await vi.advanceTimersByTimeAsync(1)
        await result
        expect(storedText(session)).toBe('Line one Line two')
        expect(events.at(-1)).toEqual({ dev: true, event: 'contextmenu.precise-fallback', detail: 'no-answer' })
        page.resolve({ text: 'Line one\nLine two', truncated: false })
        await vi.runAllTimersAsync()
        expect(storedText(session)).toBe('Line one Line two')
        expect(events.map((e) => e.event)).toEqual(['contextmenu.opened', 'contextmenu.precise-fallback'])
    })

    it('keeps the line breaks of a slow page that answers in time, and leaves no timer behind', async () => {
        vi.useFakeTimers()
        const page = heldReply()
        const { onClick, session } = setup(undefined, kernelWith(() => page.promise))
        const result = onClick(multiline, { id: 12, windowId: 7 })
        await vi.advanceTimersByTimeAsync(PRECISE_SELECTION_WAIT_MS - 1)
        page.resolve({ text: 'Line one\nLine two', truncated: false })
        await result
        expect(storedText(session)).toBe('Line one\nLine two')
        expect(vi.getTimerCount()).toBe(0)
    })

    it('falls back when the kernel reports no selection', async () => {
        const kernel = kernelWith(async () => ({ truncated: false }))
        const { onClick, events } = setup(undefined, kernel)
        await onClick(multiline, { id: 12, windowId: 7 })
        expect(events.at(-1)).toEqual({ dev: true, event: 'contextmenu.precise-fallback', detail: 'mismatch' })
    })

    it('records truncation reported by the kernel', async () => {
        const kernel = kernelWith(async () => ({ text: 'Line one\nLine two', truncated: true }))
        const { onClick, events } = setup(undefined, kernel)
        await onClick(multiline, { id: 12, windowId: 7 })
        expect(events.map((e) => e.event)).toContain('contextmenu.truncated')
    })
})

describe('global pause and site defaults in context menus', () => {
    it.each([0, 1, 2])('flips the saved state, retries one conflict and retitles the item after %s conflicts', async (conflicts) => {
        const repository = memorySettings(TEST_SETTINGS)
        let remaining = conflicts
        let synced = 0
        let opened = 0
        const events: DiagnosticEvent[] = []
        const settings = { ...repository, save: async (next: Parameters<SettingsRepository['save']>[0]) => {
            if (remaining-- > 0) throw new SettingsConflictError()
            await repository.save(next)
        } }
        const onClick = createContextMenuClickHandler({ frames: fakeFrameContext(), settings, openPanel: async () => { opened++ }, enqueueHandoff: async () => undefined, syncMenu: async () => { synced++ }, log: (event) => events.push(event) })
        await onClick({ menuItemId: PAUSE_SELECTION_MENU_ID }, undefined)
        const saved = await repository.load()
        expect(saved.sites.paused).toBe(conflicts < 2)
        expect(saved.sites.excluded).toEqual(TEST_SETTINGS.sites.excluded)
        expect(synced).toBe(1)
        expect(opened).toBe(0)
        if (conflicts === 2) expect(events).toEqual([{ event: 'site-policy.pause-failed' }])
        else {
            await onClick({ menuItemId: PAUSE_SELECTION_MENU_ID }, undefined)
            expect((await repository.load()).sites.paused).toBe(false)
        }
    })

    it('keeps the first target when the same change was already saved elsewhere', async () => {
        const repository = memorySettings(TEST_SETTINGS)
        let saves = 0
        const settings = { ...repository, save: async (next: Parameters<SettingsRepository['save']>[0]) => {
            saves++
            await repository.save(next)
            throw new SettingsConflictError()
        } }
        const onClick = createContextMenuClickHandler({ frames: fakeFrameContext(), settings, openPanel: async () => undefined, enqueueHandoff: async () => undefined, log: () => undefined })
        await onClick({ menuItemId: PAUSE_SELECTION_MENU_ID }, undefined)
        expect((await repository.load()).sites.paused).toBe(true)
        expect(saves).toBe(1)
    })

    it('keeps the explicit Translate action while inheriting the page languages during pause', async () => {
        const settings = memorySettings({ ...TEST_SETTINGS, sites: { ...TEST_SETTINGS.sites, paused: true, overrides: [{ pattern: 'example.com/docs', targetLanguage: 'ja', sourceLanguage: 'en', actionId: 'analyze' }] } })
        const snapshots: unknown[] = []
        const onClick = createContextMenuClickHandler({ frames: fakeFrameContext(), settings, openPanel: async () => undefined, enqueueHandoff: async (_window, snapshot) => { snapshots.push(snapshot) }, log: () => undefined })
        await onClick({ menuItemId: TRANSLATE_SELECTION_MENU_ID, selectionText: 'Hello world', pageUrl: 'https://example.com/docs/api' }, { id: 12, windowId: 2 })
        expect(snapshots).toEqual([{ outputRenderingFormat: 'inherit' as const, text: 'Hello world', sourceLanguage: 'en', targetLanguage: 'ja', actionId: 'translate', result: '', status: 'idle' }])
    })

    it.each([['p1', 'gpt-4o-mini'], ['gone', 'removed']])('hands the site model %s / %s to the side panel, which decides what a deleted one becomes', async (providerId, modelId) => {
        const settings = memorySettings({ ...TEST_SETTINGS, sites: { ...TEST_SETTINGS.sites, overrides: [{ pattern: 'example.com', model: { providerId, modelId } }] } })
        const snapshots: unknown[] = []
        const onClick = createContextMenuClickHandler({ frames: fakeFrameContext(), settings, openPanel: async () => undefined, enqueueHandoff: async (_window, snapshot) => { snapshots.push(snapshot) }, log: () => undefined })
        await onClick({ menuItemId: TRANSLATE_SELECTION_MENU_ID, selectionText: 'Hello world', pageUrl: 'https://example.com/docs' }, { id: 12, windowId: 2 })
        expect(snapshots).toEqual([expect.objectContaining({ text: 'Hello world', providerId, modelId, status: 'idle' })])
    })
})
