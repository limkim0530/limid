import type { BrowserContext, Page, Worker } from '@playwright/test'
import { card, expect, expectFreshWorker, selectControlText, stopExtensionWorker, test } from '../fixtures/extension'
import { openGeneralGroup } from '../fixtures/options-navigation'
import { expectQuickOriginal } from '../fixtures/quick-original'
import { workerTimerClock } from '../fixtures/timer-clock'

/**
 * Playwright cannot click native context menus or press global shortcuts, so
 * the e2e build exposes the worker's click handler. Real menu and shortcut
 * behaviour remains a manual acceptance item.
 */
const MENU_ID = 'limid.translate-selection'

async function openWorkspace(context: BrowserContext, extensionId: string): Promise<Page> {
    const page = await context.newPage()
    await page.goto(`chrome-extension://${extensionId}/sidepanel.html`)
    await expect(page.getByRole('textbox', { name: 'Original' })).toBeVisible()
    return page
}

for (const language of ['en', 'zh-CN'] as const) test(`${language} shortcut defaults match the manifest and the link opens the browser settings`, async ({ configureProvider, context, extensionId }) => {
    await configureProvider({ apiKey: 'sk-ok', language, fontSize: 'large' })
    const page = await context.newPage()
    await page.setViewportSize({ width: 320, height: 640 })
    await page.goto(`chrome-extension://${extensionId}/options.html`)
    await openGeneralGroup(page, 'shortcuts')
    const section = page.locator('.shortcuts-section')
    await expect(section.getByRole('heading')).toHaveText(language === 'en' ? 'Default keyboard shortcuts' : '默认快捷键')
    const commands = await page.evaluate(() => chrome.runtime.getManifest().commands!)
    for (const [id, label] of [['_execute_action', language === 'en' ? 'Open side panel' : '打开侧栏'], ['translate-selection', language === 'en' ? 'Translate selection' : '翻译选区']] as const) {
        const keys = await section.locator('.setting-row').filter({ hasText: label }).locator('kbd').allTextContents()
        const letter = id === '_execute_action' ? 'S' : 'T'
        expect(keys).toEqual(['Alt/Option', 'Shift', letter])
        expect(commands[id]?.suggested_key).toEqual({ default: 'Alt+Shift+' + letter })
    }
    expect(await section.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
    const opened = context.waitForEvent('page')
    await section.getByRole('button', { name: language === 'en' ? 'Open browser shortcut settings' : '打开浏览器快捷键设置', exact: true }).click()
    await expect(await opened).toHaveURL('chrome://extensions/shortcuts')
})

interface E2EHooks {
    contextMenuClick: (info: unknown, tab: unknown) => Promise<void> | undefined
    command: (command: string, tab: unknown) => Promise<void> | undefined
}

async function clickMenu(worker: Worker, windowId: number, selectionText: string, extra: { tabId?: number; frameId?: number } = {}): Promise<void> {
    await worker.evaluate(async ({ windowId, selectionText, menuId, extra }) => {
        const hook = (globalThis as unknown as { __limidE2E: E2EHooks }).__limidE2E
        await hook.contextMenuClick(
            { menuItemId: menuId, selectionText, ...(extra.frameId !== undefined ? { frameId: extra.frameId } : {}) },
            { windowId, ...(extra.tabId !== undefined ? { id: extra.tabId } : {}) },
        )
    }, { windowId, selectionText, menuId: MENU_ID, extra })
}

async function runCommand(worker: Worker, command: string, tabId: number | undefined): Promise<void> {
    await worker.evaluate(async ({ command, tabId }) => {
        const hook = (globalThis as unknown as { __limidE2E: E2EHooks }).__limidE2E
        await hook.command(command, tabId === undefined ? undefined : { id: tabId })
    }, { command, tabId })
}

/** The loopback origin is pre-authorized in the e2e manifest, so tab URLs are visible to the worker. */
async function tabIdFor(worker: Worker, url: string): Promise<number> {
    const id = await worker.evaluate(async (url) => {
        const tabs = await chrome.tabs.query({})
        return tabs.find((tab) => tab.url === url)?.id ?? -1
    }, url)
    if (id < 0) throw new Error('No tab for ' + url)
    return id
}

/** Programmatic selection: what a keyboard user ends up with, without any pointer events. */
async function selectAll(page: Page, selector: string): Promise<void> {
    await page.evaluate((selector) => {
        const element = document.querySelector(selector)
        if (!element) throw new Error('missing ' + selector)
        document.getSelection()?.selectAllChildren(element)
    }, selector)
}

/** `update` resolves only for an existing item, so it doubles as an existence probe. */
async function menuItemExists(worker: Worker, id = MENU_ID): Promise<boolean> {
    return worker.evaluate(async (menuId) => {
        try { await chrome.contextMenus.update(menuId, { enabled: true }); return true } catch { return false }
    }, id)
}

test.describe('context menu and manifest', () => {
    test('manifest declares the menu permission, the open-panel command and all icon sizes', async ({ context, extensionId }) => {
        const page = await context.newPage()
        await page.goto(`chrome-extension://${extensionId}/manifest.json`)
        const manifest = JSON.parse(await page.locator('body').innerText()) as {
            permissions: string[]; host_permissions: string[]; optional_host_permissions?: string[]; commands: Record<string, unknown>; icons: Record<string, string>
            web_accessible_resources: { resources: string[]; matches: string[] }[]
        }
        expect([...manifest.permissions].sort()).toEqual(['alarms', 'contextMenus', 'scripting', 'sidePanel', 'storage', 'webNavigation'])
        // Resident site access: Provider requests and area capture need no runtime prompt.
        expect(manifest.host_permissions).toEqual(['<all_urls>'])
        expect(manifest).not.toHaveProperty('optional_host_permissions')
        expect(manifest.web_accessible_resources.filter(group => group.resources.includes('region-capture.html'))).toEqual([{ resources: ['region-capture.html'], matches: ['<all_urls>'] }])
        expect(manifest.commands).toHaveProperty('_execute_action')
        expect(manifest.commands).toHaveProperty('translate-selection')
        expect((manifest.commands['translate-selection'] as { suggested_key: { default: string } }).suggested_key.default).toBe('Alt+Shift+T')
        expect((manifest.commands['capture-region'] as { suggested_key: { default: string } }).suggested_key.default).toBe('Alt+Shift+O')
        expect(Object.keys(manifest.icons).sort()).toEqual(['128', '16', '32', '48'])
        await page.close()
    })

    test('a menu click opens the workspace with the trimmed selection and issues no request', async ({ configureProvider, context, extensionId, serviceWorker, server }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const page = await openWorkspace(context, extensionId)
        const windowId = await page.evaluate(async () => (await chrome.windows.getCurrent()).id ?? -1)
        await clickMenu(serviceWorker, windowId, '  Selected on a page  ')
        await expect(page.getByRole('textbox', { name: 'Original' })).toHaveValue('Selected on a page')
        await expect(page.locator('main')).toHaveAttribute('data-status', 'idle')
        expect(server.requests).toHaveLength(0)
    })

    test('a menu selection directly opens and preserves existing text for Back', async ({ configureProvider, context, extensionId, serviceWorker, server }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const page = await openWorkspace(context, extensionId)
        await page.getByRole('textbox', { name: 'Original' }).fill('My existing work')
        const windowId = await page.evaluate(async () => (await chrome.windows.getCurrent()).id ?? -1)
        await clickMenu(serviceWorker, windowId, 'Incoming selection')
        await expect(page.getByRole('textbox', { name: 'Original' })).toHaveValue('Incoming selection')
        await expect(page.getByRole('button', { name: 'Replace current task' })).toHaveCount(0)
        await page.getByRole('button', { name: 'Back', exact: true }).click()
        await expect(page.getByRole('textbox', { name: 'Original' })).toHaveValue('My existing work')
        expect(server.requests).toHaveLength(0)
    })

    test('the menu item registered on install survives an actual worker restart', async ({ context, extensionId, serviceWorker }) => {
        // Registration is asynchronous (`removeAll` then `create`); a fast worker can answer before it has finished.
        await expect.poll(() => menuItemExists(serviceWorker)).toBe(true)
        const page = await openWorkspace(context, extensionId)
        await stopExtensionWorker(context, serviceWorker, page)
        await page.getByRole('textbox', { name: 'Original' }).fill('wake')
        await expectFreshWorker(context, serviceWorker)
        const fresh = context.serviceWorkers().find((worker) => worker.url() === serviceWorker.url())
        if (!fresh) throw new Error('Worker did not restart')
        expect(await menuItemExists(fresh)).toBe(true)
        for (const id of ['limid.capture-region', 'limid.capture-image', 'limid.pause-selection']) expect(await menuItemExists(fresh, id)).toBe(true)
        for (const id of ['limid.disable-site', 'limid.allow-capture']) expect(await menuItemExists(fresh, id)).toBe(false)
    })
})

test.describe('context menu switch', () => {
    test('hides every item, keeps them hidden after another menu change, and shows them again', async ({ configureProvider, context, extensionId, serviceWorker }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        await expect.poll(() => menuItemExists(serviceWorker)).toBe(true)
        // Chrome offers no way to read an item, so the worker notes what it sets.
        await serviceWorker.evaluate(() => {
            const update = chrome.contextMenus.update.bind(chrome.contextMenus), items: Record<string, boolean | undefined> = {}
            Object.assign(globalThis, { __menuItems: items })
            chrome.contextMenus.update = ((id: string, properties: { visible?: boolean }) => { items[id] = properties.visible; return update(id, properties) }) as typeof chrome.contextMenus.update
        })
        const items = () => serviceWorker.evaluate(() => (globalThis as unknown as { __menuItems: Record<string, boolean> }).__menuItems)
        const all = (visible: boolean) => ({ 'limid.translate-selection': visible, 'limid.capture-region': visible, 'limid.capture-image': visible, 'limid.pause-selection': visible })
        const page = await context.newPage()
        await page.goto(`chrome-extension://${extensionId}/options.html`)
        await openGeneralGroup(page, 'selection')
        const shown = page.getByRole('checkbox', { name: 'Show Limid in the context menu', exact: true })
        const save = page.getByRole('button', { name: 'Save changes', exact: true })
        await expect(shown).toBeChecked()

        await shown.uncheck()
        await save.click()
        await expect(save).toBeDisabled()
        await expect.poll(items).toEqual(all(false))

        // Pausing changes the title of an item and must not bring the items back.
        await serviceWorker.evaluate(async () => { await (globalThis as unknown as { __limidE2E: E2EHooks }).__limidE2E.contextMenuClick({ menuItemId: 'limid.pause-selection' }, undefined) })
        await expect.poll(items).toEqual(all(false))

        await page.reload()
        await openGeneralGroup(page, 'selection')
        await expect(shown).not.toBeChecked()
        await shown.check()
        await save.click()
        await expect(save).toBeDisabled()
        await expect.poll(items).toEqual(all(true))
    })
})

test.describe('precise selection and the translate-selection command', () => {
    test('a menu click on a page with the kernel keeps the selection line breaks', async ({ configureProvider, context, extensionId, serviceWorker, openFixturePage, server }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const panel = await openWorkspace(context, extensionId)
        const page = await openFixturePage('multiline')
        await selectAll(page, '#para')
        const tabId = await tabIdFor(serviceWorker, server.pageUrl('multiline'))
        const windowId = await panel.evaluate(async () => (await chrome.windows.getCurrent()).id ?? -1)
        // Chrome hands the worker the collapsed form; the kernel supplies the precise one.
        await clickMenu(serviceWorker, windowId, 'Line one Line two', { tabId })
        await expect(panel.getByRole('textbox', { name: 'Original' })).toHaveValue('Line one\nLine two')
        expect(server.requests).toHaveLength(0)
    })

    test('falls back to selectionText when it no longer matches the page or comes from an absent frame document', async ({ configureProvider, context, extensionId, serviceWorker, openFixturePage, server }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const panel = await openWorkspace(context, extensionId)
        const page = await openFixturePage('multiline')
        await selectAll(page, '#para')
        const tabId = await tabIdFor(serviceWorker, server.pageUrl('multiline'))
        const windowId = await panel.evaluate(async () => (await chrome.windows.getCurrent()).id ?? -1)
        await clickMenu(serviceWorker, windowId, 'Something the user selected later', { tabId })
        await expect(panel.getByRole('textbox', { name: 'Original' })).toHaveValue('Something the user selected later')
        await panel.getByRole('textbox', { name: 'Original' }).fill('')
        await clickMenu(serviceWorker, windowId, 'Line one Line two', { tabId, frameId: 1 })
        await expect(panel.getByRole('textbox', { name: 'Original' })).toHaveValue('Line one Line two')
    })

    test('a page that hangs after the menu opened still hands over the text from Chrome', async ({ configureProvider, context, extensionId, serviceWorker, openFixturePage, server }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const panel = await openWorkspace(context, extensionId)
        const page = await openFixturePage('multiline')
        await selectAll(page, '#para')
        const tabId = await tabIdFor(serviceWorker, server.pageUrl('multiline'))
        const windowId = await panel.evaluate(async () => (await chrome.windows.getCurrent()).id ?? -1)
        const clock = await workerTimerClock(serviceWorker, [3_000])
        const inspector = await context.newCDPSession(page)
        await inspector.send('Debugger.enable')
        // The main thread really stops here, so the content script cannot answer and Chrome does not reject either.
        const paused = new Promise<void>(resolve => { inspector.once('Debugger.paused', () => resolve()) })
        const stuck = inspector.send('Runtime.evaluate', { expression: 'debugger' })
        await paused
        try {
            const clicked = clickMenu(serviceWorker, windowId, 'Line one Line two', { tabId })
            await expect.poll(() => serviceWorker.evaluate('globalThis.__testTimerClock.pending()')).toEqual([{ remaining: 3_000 }])
            await clock.runFor(2_999)
            await expect(panel.getByRole('textbox', { name: 'Original' })).toHaveValue('')
            await clock.runFor(1)
            await clicked
            await expect(panel.getByRole('textbox', { name: 'Original' })).toHaveValue('Line one Line two')
        } finally {
            await inspector.send('Debugger.resume')
            await stuck
            await inspector.detach()
            await clock.dispose()
        }
        // The page runs again; its late answer changes nothing.
        await expect(page.locator('#para')).toBeVisible()
        await expect(panel.getByRole('textbox', { name: 'Original' })).toHaveValue('Line one Line two')
        expect(server.requests).toHaveLength(0)
    })

    test('the command opens the Quick UI on the live selection and does nothing without one', async ({ configureProvider, serviceWorker, openFixturePage, server }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const page = await openFixturePage('multiline')
        const tabId = await tabIdFor(serviceWorker, server.pageUrl('multiline'))
        await runCommand(serviceWorker, 'translate-selection', tabId)
        await expect(card(page)).toHaveCount(0)
        expect(server.requests).toHaveLength(0)

        await selectAll(page, '#para')
        await runCommand(serviceWorker, 'translate-selection', tabId)
        await expect(card(page)).toBeVisible()
        await expectQuickOriginal(card(page), /Line one/)
        await expect(card(page)).toHaveAttribute('data-status', 'completed', { timeout: 15_000 })
        expect(server.requests).toHaveLength(1)
        expect((server.requests[0]!.body as { messages: { content: string }[] }).messages.at(-1)?.content).toContain('Line one\nLine two')
    })

    test('the command ignores tabs without a kernel and unknown commands', async ({ context, extensionId, serviceWorker }) => {
        const panel = await openWorkspace(context, extensionId)
        const panelTabId = await panel.evaluate(async () => (await chrome.tabs.getCurrent())?.id ?? -1)
        // Extension pages have no content script: sendMessage rejects and the worker only logs.
        await runCommand(serviceWorker, 'translate-selection', panelTabId)
        await runCommand(serviceWorker, 'translate-selection', undefined)
        await runCommand(serviceWorker, 'something-else', panelTabId)
        await expect(panel.getByRole('textbox', { name: 'Original' })).toHaveValue('')
    })
})

test.describe('precise selection inside text controls', () => {
    test('the menu and the command read the focused textarea selection, not the whole value', async ({ configureProvider, context, extensionId, serviceWorker, openFixturePage, server }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const panel = await openWorkspace(context, extensionId)
        const page = await openFixturePage()
        await selectControlText(page, '#ta', 5, 9)
        const tabId = await tabIdFor(serviceWorker, server.pageUrl('basic'))
        const windowId = await panel.evaluate(async () => (await chrome.windows.getCurrent()).id ?? -1)
        // Chrome passes the control's selected text; the kernel confirms it from `selectionStart` / `selectionEnd`.
        await clickMenu(serviceWorker, windowId, 'text', { tabId })
        await expect(panel.getByRole('textbox', { name: 'Original' })).toHaveValue('text')
        expect(server.requests).toHaveLength(0)

        await runCommand(serviceWorker, 'translate-selection', tabId)
        await expect(card(page)).toBeVisible()
        await expectQuickOriginal(card(page), 'text')
        await expect(card(page)).toHaveAttribute('data-status', 'completed', { timeout: 15_000 })
        expect(server.requests).toHaveLength(1)
        const content = (server.requests[0]!.body as { messages: { content: string }[] }).messages.at(-1)?.content ?? ''
        expect(content).toContain('text')
        expect(content).not.toContain('Some text in a textarea')
    })
})
