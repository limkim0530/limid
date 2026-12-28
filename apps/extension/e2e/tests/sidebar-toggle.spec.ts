import type { WorkbenchSession } from '@limid/contracts'
import type { Page, Worker } from '@playwright/test'
import { card, expect, selectElementText, test, trigger, waitForKernelReady } from '../fixtures/extension'
import { nativeSidePanel } from '../fixtures/native-side-panel'

test.use({ nativeSidePanel: true })

const original = 'document.querySelector("#workbench-input").value'
async function tab(worker: Worker, page: Page) {
    return worker.evaluate(async url => {
        const matches = (await chrome.tabs.query({})).filter(tab => tab.url === url)
        if (matches.length !== 1 || matches[0]?.id === undefined) throw new Error('Expected a unique source tab')
        return { id: matches[0].id, windowId: matches[0].windowId }
    }, page.url())
}
async function draft(worker: Worker, windowId: number): Promise<WorkbenchSession | undefined> {
    return worker.evaluate(async id => (await chrome.storage.session.get(`workbench.window.${id}`))[`workbench.window.${id}`] as WorkbenchSession | undefined, windowId)
}
async function counts(worker: Worker): Promise<{ history: number; vocabulary: number }> {
    return worker.evaluate(async () => {
        const open = indexedDB.open('limid', 3)
        open.onupgradeneeded = () => open.transaction?.abort()
        const db = await new Promise<IDBDatabase>((resolve, reject) => { open.onsuccess = () => resolve(open.result); open.onerror = () => reject(open.error ?? new Error('Database open failed')) })
        try {
            const tx = db.transaction(['history', 'vocabulary'], 'readonly')
            const complete = new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error ?? new Error('Count transaction failed')) })
            const count = (name: string) => new Promise<number>((resolve, reject) => { const request = tx.objectStore(name).count(); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error ?? new Error('Count failed')) })
            const [history, vocabulary] = await Promise.all([count('history'), count('vocabulary')])
            await complete
            return { history, vocabulary }
        } finally { db.close() }
    })
}

test.describe('native action toggle', () => {
    test('opens, closes and reopens the actual side panel without clearing a saved draft or requesting translation', async ({ configureProvider, context, extensionId, serviceWorker, openFixturePage, server }, info) => {
        await configureProvider({ apiKey: 'sk-ok', language: 'en' })
        const page = await openFixturePage(), source = await tab(serviceWorker, page)
        const native = await nativeSidePanel(context, extensionId)
        try {
            expect(await serviceWorker.evaluate(() => chrome.sidePanel.getPanelBehavior())).toEqual({ openPanelOnActionClick: true })
            expect(await serviceWorker.evaluate(() => chrome.action.onClicked.hasListeners())).toBe(false)
            const manifest = await serviceWorker.evaluate(() => chrome.runtime.getManifest())
            expect(manifest.minimum_chrome_version).toBe('116')
            expect(manifest.commands?._execute_action?.suggested_key).toEqual({ default: 'Alt+Shift+S' })
            expect(await serviceWorker.evaluate(() => chrome.action.getTitle({}))).toBe('Open or close Limid')
            const settings = await serviceWorker.evaluate(() => chrome.storage.local.get(null))
            expect(await native.contexts()).toHaveLength(0)
            await native.trigger(page)
            await expect.poll(async () => (await native.contexts()).length).toBe(1)
            const opened = await native.panel(source.windowId)
            expect(await opened.evaluate<string>('document.visibilityState')).toBe('visible')
            await opened.insertText('Keep my unsent draft')
            await expect.poll(async () => (await draft(serviceWorker, source.windowId))?.draft?.text).toBe('Keep my unsent draft')
            await opened.screenshot(info.outputPath('native-side-panel-open-en.png'))
            await native.trigger(page)
            await expect.poll(async () => (await native.contexts()).length).toBe(0)
            await native.trigger(page)
            await expect.poll(async () => (await native.contexts()).length).toBe(1)
            const reopened = await native.panel(source.windowId)
            expect(reopened.targetId).not.toBe(opened.targetId)
            expect(await reopened.evaluate<string>(original)).toBe('Keep my unsent draft')
            // Opening the panel writes one thing: when the use began, for the backup reminder.
            expect(await serviceWorker.evaluate(() => chrome.storage.local.get(null))).toEqual({ ...settings, backupReminder: { version: 1, startedAt: expect.any(Number) } })
            expect(server.requests).toHaveLength(0)
            await info.attach('native-action-evidence', { body: JSON.stringify({ browser: await native.version(), source, opened: opened.targetId, reopened: reopened.targetId, contexts: await native.contexts(), physicalShortcutDriven: false }), contentType: 'application/json' })
        } finally { await native.dispose() }
    })

    test('keeps the native panels of two browser windows independent', async ({ configureProvider, context, extensionId, serviceWorker, openFixturePage, server }) => {
        await configureProvider({ apiKey: 'sk-ok', language: 'en' })
        const first = await openFixturePage(), source = await tab(serviceWorker, first)
        const secondUrl = server.pageUrl('basic') + '?test=second-window'
        const ready = context.waitForEvent('page', { predicate: page => page.url() === secondUrl })
        const secondWindow = await serviceWorker.evaluate(url => chrome.windows.create({ url, focused: false }), secondUrl)
        const secondWindowId = secondWindow?.id
        if (secondWindowId === undefined) throw new Error('The second native window was not created')
        const second = context.pages().find(page => page.url() === secondUrl) ?? await ready
        await second.waitForLoadState('load')
        await waitForKernelReady(second, extensionId)
        const native = await nativeSidePanel(context, extensionId)
        try {
            await native.trigger(first)
            await expect.poll(async () => (await native.contexts()).length).toBe(1)
            expect((await native.panel(source.windowId)).windowId).toBe(source.windowId)
            await native.trigger(second)
            await expect.poll(async () => (await native.contexts()).length).toBe(2)
            expect((await native.panel(secondWindowId)).windowId).toBe(secondWindowId)
            await native.trigger(first)
            await expect.poll(async () => (await native.contexts()).length).toBe(1)
            expect((await native.panel(secondWindowId)).windowId).toBe(secondWindowId)
            await native.trigger(first)
            await expect.poll(async () => (await native.contexts()).length).toBe(2)
            await native.trigger(second)
            await expect.poll(async () => (await native.contexts()).length).toBe(1)
            expect((await native.panel(source.windowId)).windowId).toBe(source.windowId)
            expect(server.requests).toHaveLength(0)
        } finally { await native.dispose() }
    })

    test('reapplies native action behavior after stopping and waking the actual worker', async ({ configureProvider, context, extensionId, serviceWorker, openFixturePage, server }) => {
        await configureProvider({ apiKey: 'sk-ok', language: 'en' })
        const page = await openFixturePage(), native = await nativeSidePanel(context, extensionId)
        try {
            await native.trigger(page)
            await expect.poll(async () => (await native.contexts()).length).toBe(1)
            await native.trigger(page)
            await expect.poll(async () => (await native.contexts()).length).toBe(0)
            await serviceWorker.evaluate(() => { Object.assign(globalThis, { __limidE2EBeforeRestart: true }) })
            await native.restartWorker()
            const current = context.serviceWorkers().filter(worker => worker.url() === serviceWorker.url()).at(-1)!
            expect(await current.evaluate(() => '__limidE2EBeforeRestart' in globalThis)).toBe(false)
            expect(await current.evaluate(() => chrome.sidePanel.getPanelBehavior())).toEqual({ openPanelOnActionClick: true })
            await native.trigger(page)
            await expect.poll(async () => (await native.contexts()).length).toBe(1)
            await native.trigger(page)
            await expect.poll(async () => (await native.contexts()).length).toBe(0)
            expect(server.requests).toHaveLength(0)
        } finally { await native.dispose() }
    })

    test('accepts explicit Quick handoff and context-menu tasks while the native panel is already open', async ({ configureProvider, context, extensionId, serviceWorker, openFixturePage, server }) => {
        await configureProvider({ apiKey: 'sk-ok', language: 'en' })
        const page = await openFixturePage(), source = await tab(serviceWorker, page), native = await nativeSidePanel(context, extensionId)
        try {
            await native.trigger(page)
            await expect.poll(async () => (await native.contexts()).length).toBe(1)
            const panel = await native.panel(source.windowId)
            await selectElementText(page, '#para')
            const text = await page.evaluate(() => document.getSelection()!.toString())
            await trigger(page).click()
            await expect(card(page)).toHaveAttribute('data-status', 'completed')
            await card(page).getByRole('button', { name: 'Open in side panel', exact: true }).click()
            await expect(card(page)).toHaveCount(0)
            await expect.poll(() => panel.evaluate<string>(original)).toBe(text)
            expect(await native.contexts()).toHaveLength(1)
            expect((await native.panel(source.windowId)).targetId).toBe(panel.targetId)
            expect(server.requests).toHaveLength(1)
            const nextText = 'A second explicit selection task.'
            await page.locator('#para').evaluate((element, text) => { element.textContent = text }, nextText)
            await selectElementText(page, '#para')
            expect(await page.evaluate(() => document.getSelection()!.toString())).toBe(nextText)
            await serviceWorker.evaluate(async ({ source, text, pageUrl }) => {
                const hooks = (globalThis as unknown as { __limidE2E: { contextMenuClick(info: unknown, tab: unknown): Promise<void> } }).__limidE2E
                await hooks.contextMenuClick({ menuItemId: 'limid.translate-selection', selectionText: text, pageUrl, frameId: 0 }, source)
            }, { source, text: nextText, pageUrl: page.url() })
            await expect.poll(() => panel.evaluate<string>(original)).toBe(nextText)
            await panel.clickText('Translate', 'button.primary')
            await expect.poll(() => server.requests.filter(request => request.completed).length).toBe(2)
            expect(await native.contexts()).toHaveLength(1)
            expect((await native.panel(source.windowId)).targetId).toBe(panel.targetId)
            const before = await counts(serviceWorker)
            expect(before.history).toBe(2)
            await native.trigger(page)
            await expect.poll(async () => (await native.contexts()).length).toBe(0)
            await native.trigger(page)
            await expect.poll(async () => (await native.contexts()).length).toBe(1)
            expect(await (await native.panel(source.windowId)).evaluate<string>(original)).toBe(nextText)
            expect(server.requests).toHaveLength(2)
            expect(await counts(serviceWorker)).toEqual(before)
        } finally { await native.dispose() }
    })

    test('cancels the existing stream on native close and does not restart it when reopened', async ({ configureProvider, context, extensionId, serviceWorker, openFixturePage, server }) => {
        await configureProvider({ apiKey: 'sk-ok', language: 'en' })
        const page = await openFixturePage(), source = await tab(serviceWorker, page), native = await nativeSidePanel(context, extensionId)
        const release = server.holdNextStream('after-first-delta')
        try {
            await native.trigger(page)
            await expect.poll(async () => (await native.contexts()).length).toBe(1)
            const panel = await native.panel(source.windowId)
            await panel.insertText('Close while streaming')
            await expect.poll(async () => (await draft(serviceWorker, source.windowId))?.draft?.text).toBe('Close while streaming')
            await panel.clickText('Translate', 'button.primary')
            await expect.poll(() => server.requests.length).toBe(1)
            expect(server.requests[0]!.completed).toBe(false)
            await native.trigger(page)
            await expect.poll(async () => (await native.contexts()).length).toBe(0)
            await expect.poll(() => server.requests[0]!.aborted).toBe(true)
            release()
            await native.trigger(page)
            await expect.poll(async () => (await native.contexts()).length).toBe(1)
            expect(await (await native.panel(source.windowId)).evaluate<string>(original)).toBe('Close while streaming')
            expect(server.requests).toHaveLength(1)
        } finally { release(); await native.dispose() }
    })
})
