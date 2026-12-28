import { openGeneralGroup } from '../fixtures/options-navigation'
import type { BrowserContext, Page, Worker } from '@playwright/test'
import { card, expect, selectElementText, test, trigger } from '../fixtures/extension'
import { timerClock } from '../fixtures/timer-clock'
import { waitForFramePolicy } from '../fixtures/frame-context'

/**
 * Site exclusion rules. The loopback fixture host is `127.0.0.1`, so that is
 * the rule under test. Playwright cannot click native context menus or press
 * global shortcuts, so the e2e build's handler hooks are used, exactly as in
 * context-menu.spec.ts.
 */
const TRANSLATE_MENU_ID = 'limid.translate-selection'

interface E2EHooks {
    contextMenuClick: (info: unknown, tab: unknown) => Promise<void> | undefined
    command: (command: string, tab: unknown) => Promise<void> | undefined
}

async function openSettings(context: BrowserContext, extensionId: string): Promise<Page> {
    const page = await context.newPage()
    await page.goto(`chrome-extension://${extensionId}/options.html`)
    await expect(page.getByRole('button', { name: 'Add provider', exact: true })).toBeVisible()
    await openGeneralGroup(page, 'sites')
    await expect(page.getByRole('textbox', { name: 'Site to exclude' })).toBeVisible()
    return page
}

async function saveSettings(page: Page): Promise<void> {
    const button = page.getByRole('button', { name: 'Save changes', exact: true })
    await button.click()
    await expect(button).toBeDisabled()
    await expect(page.locator('.save-state').filter({ hasText: /^Saved$/ })).toBeVisible()
}

async function openWorkspace(context: BrowserContext, extensionId: string): Promise<Page> {
    const page = await context.newPage()
    await page.goto(`chrome-extension://${extensionId}/sidepanel.html`)
    await expect(page.getByRole('textbox', { name: 'Original' })).toBeVisible()
    return page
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

const windowIdOf = (extensionPage: Page): Promise<number> => extensionPage.evaluate(async () => (await chrome.windows.getCurrent()).id ?? -1)

async function clickMenu(worker: Worker, info: Record<string, unknown>, tab: Record<string, unknown>): Promise<void> {
    await worker.evaluate(async ({ info, tab }) => {
        const hook = (globalThis as unknown as { __limidE2E: E2EHooks }).__limidE2E
        await hook.contextMenuClick(info, tab)
    }, { info, tab })
}

async function runCommand(worker: Worker, command: string, tabId: number): Promise<void> {
    await worker.evaluate(async ({ command, tabId }) => {
        const hook = (globalThis as unknown as { __limidE2E: E2EHooks }).__limidE2E
        await hook.command(command, { id: tabId })
    }, { command, tabId })
}

/** Programmatic selection, as a keyboard user would end up with: no pointer events, so no trigger either way. */
async function selectAll(page: Page, selector: string): Promise<void> {
    await page.evaluate((selector) => {
        const element = document.querySelector(selector)
        if (!element) throw new Error('missing ' + selector)
        document.getSelection()?.selectAllChildren(element)
    }, selector)
}

const siteInput = (page: Page) => page.getByRole('textbox', { name: 'Site to exclude' })
const listedSites = (page: Page) => page.getByRole('list', { name: 'Excluded sites' }).locator('code')
async function addSite(page: Page, rule: string): Promise<void> {
    await siteInput(page).fill(rule)
    await page.getByRole('button', { name: 'Add', exact: true }).click()
}

/**
 * Collapse the page selection with a click on the page margin before selecting again: a mouse press
 * on text that is still selected starts a drag-and-drop of that text instead of a new selection, and
 * then no pointerup ever reaches the kernel.
 */
async function clearSelection(page: Page): Promise<void> {
    await page.mouse.click(5, 5)
    await expect.poll(() => page.evaluate(() => document.getSelection()?.isCollapsed ?? true)).toBe(true)
}

test.describe('site exclusion rules', () => {
    test('an excluded site shows no trigger and ignores the command, while the context menu still reaches the side panel', async ({ configureProvider, context, extensionId, serviceWorker, openFixturePage, server }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const options = await openSettings(context, extensionId)
        await addSite(options, '127.0.0.1')
        await expect(listedSites(options)).toHaveText(['127.0.0.1'])
        await saveSettings(options)

        const page = await openFixturePage('multiline')
        const clock = await timerClock(page, extensionId, { delays: [0, 150, 300, 500], frames: true })
        await selectElementText(page, '#other')
        await clock.runFor(400)
        await expect(trigger(page)).toHaveCount(0)

        await selectAll(page, '#para')
        const tabId = await tabIdFor(serviceWorker, server.pageUrl('multiline'))
        await runCommand(serviceWorker, 'translate-selection', tabId)
        await clock.runFor(400)
        await expect(card(page)).toHaveCount(0)

        // The explicit context menu action is untouched, including the kernel's precise (line-break keeping) selection.
        const panel = await openWorkspace(context, extensionId)
        await clickMenu(serviceWorker, { menuItemId: TRANSLATE_MENU_ID, selectionText: 'Line one Line two' }, { id: tabId, windowId: await windowIdOf(panel) })
        await expect(panel.getByRole('textbox', { name: 'Original' })).toHaveValue('Line one\nLine two')
        expect(server.requests).toHaveLength(0)
        await clock.dispose()
    })

    test('a rule reaches open pages without a reload, closes an open card and lifts again when removed', async ({ configureProvider, context, extensionId, openFixturePage }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const page = await openFixturePage()
        await selectElementText(page, '#para')
        await expect(trigger(page)).toBeVisible()
        await trigger(page).click()
        await expect(card(page)).toBeVisible()

        const options = await openSettings(context, extensionId)
        await addSite(options, '127.0.0.1')
        await saveSettings(options)
        await expect(card(page)).toHaveCount(0)
        await expect(trigger(page)).toHaveCount(0)
        await waitForFramePolicy(page, page.mainFrame(), extensionId, false)
        await clearSelection(page)
        await selectElementText(page, '#para')
        await expect(trigger(page)).toHaveCount(0)

        await options.getByRole('button', { name: 'Remove 127.0.0.1', exact: true }).click()
        await expect(listedSites(options)).toHaveCount(0)
        await saveSettings(options)
        await clearSelection(page)
        await selectElementText(page, '#para')
        await expect(trigger(page)).toBeVisible()
    })

    test('the Sites section validates, normalises and de-duplicates entries; an unrelated rule leaves the page alone', async ({ configureProvider, context, extensionId, openFixturePage }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const options = await openSettings(context, extensionId)
        for (const bad of ['example .com', 'a.*.com']) {
            await addSite(options, bad)
            await expect(options.getByRole('alert').filter({ hasText: 'Enter a host name such as example.com' })).toBeVisible()
            await expect(siteInput(options)).toHaveValue(bad)
        }
        await expect(listedSites(options)).toHaveCount(0)

        await addSite(options, 'https://Example.com/?y=1')
        await expect(listedSites(options)).toHaveText(['example.com'])
        await expect(siteInput(options)).toHaveValue('')
        await addSite(options, '*.example.com')
        await expect(options.getByRole('status').filter({ hasText: 'Already listed.' })).toBeVisible()
        await expect(siteInput(options)).toHaveValue('')
        await expect(listedSites(options)).toHaveText(['example.com'])
        await siteInput(options).fill('docs.example.com')
        await siteInput(options).press('Enter')
        await expect(listedSites(options)).toHaveText(['example.com', 'docs.example.com'])
        await saveSettings(options)

        const page = await openFixturePage()
        await selectElementText(page, '#para')
        await expect(trigger(page)).toBeVisible()
    })

    test('the page bundles carry no site rules and the manifest permissions match the current contract', async ({ context, extensionId }) => {
        const page = await context.newPage()
        for (const file of ['content-scripts/content.js', 'quick-ui.js']) {
            await page.goto(`chrome-extension://${extensionId}/${file}`)
            const source = await page.locator('body').innerText()
            expect(source.length).toBeGreaterThan(1000)
            expect(source).not.toContain('sites.excluded')
            expect(source).not.toContain('Each site can be listed only once')
            expect(source).not.toContain('Enter a host name such as example.com')
        }
        // The host-label validator only exists in contracts and Core; the kernel bundles neither. (The Quick UI carries
        // the same DNS label pattern through marked's autolinks, so it is only checked on the kernel.)
        await page.goto(`chrome-extension://${extensionId}/content-scripts/content.js`)
        expect(await page.locator('body').innerText()).not.toContain('{0,61}')
        await page.goto(`chrome-extension://${extensionId}/manifest.json`)
        const manifest = JSON.parse(await page.locator('body').innerText()) as { permissions: string[] }
        expect([...manifest.permissions].sort()).toEqual(['alarms', 'contextMenus', 'scripting', 'sidePanel', 'storage', 'webNavigation'])
    })
})
