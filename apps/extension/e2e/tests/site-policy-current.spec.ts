import { choosePageSelect, pageSelectValue } from '../fixtures/page-controls'
import { chooseSettingsRadio, chooseGeneralGroup, openGeneralGroup  } from '../fixtures/options-navigation'
import { readFileSync } from 'node:fs'
import type { BrowserContext, Locator, Page, Worker } from '@playwright/test'
import { card, expect, keepPanelInTab, selectControlText, selectElementText, test, trigger, retryTranslation, openTaskOptions } from '../fixtures/extension'
import { waitForFramePolicyApplication, waitForFramePolicy } from '../fixtures/frame-context'
import { timerClock } from '../fixtures/timer-clock'

async function optionsPage(context: BrowserContext, extensionId: string): Promise<Page> {
    const page = await context.newPage()
    await page.goto(`chrome-extension://${extensionId}/options.html`)
    await openGeneralGroup(page, 'sites')
    await expect(page.getByRole('textbox', { name: 'Site to exclude', exact: true })).toBeVisible()
    return page
}
const sites = (page: Page): Locator => page.getByRole('region', { name: 'Site settings', exact: true })
async function save(page: Page): Promise<void> {
    await page.getByRole('button', { name: 'Save changes', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Save changes', exact: true })).toBeDisabled()
}
async function add(page: Page, input: string, text: string, label: string): Promise<void> {
    await sites(page).getByRole('textbox', { name: input, exact: true }).fill(text)
    await sites(page).getByRole('button', { name: label, exact: true }).click()
}
async function clear(page: Page): Promise<void> {
    await page.mouse.click(5, 5)
    await page.evaluate(() => { document.getSelection()?.removeAllRanges() })
}
async function openCard(page: Page, selector = '#para'): Promise<void> {
    await clear(page)
    await selectElementText(page, selector)
    await expect(trigger(page)).toBeVisible()
    await trigger(page).click()
    await expect(card(page)).toBeVisible()
}
/** Clicks the pause item and returns the title it has afterwards; Chrome offers no way to read a menu title. */
async function togglePause(worker: Worker): Promise<string | undefined> {
    return worker.evaluate(async () => {
        const hook = (globalThis as unknown as { __limidE2E: { contextMenuClick: (info: unknown, tab: unknown) => Promise<void> } }).__limidE2E
        const update = chrome.contextMenus.update.bind(chrome.contextMenus)
        let title: string | undefined
        chrome.contextMenus.update = ((id: string, properties: { title?: string }) => {
            if (id === 'limid.pause-selection') title = properties.title
            return update(id, properties)
        }) as typeof chrome.contextMenus.update
        try { await hook.contextMenuClick({ menuItemId: 'limid.pause-selection' }, undefined) }
        finally { chrome.contextMenus.update = update }
        return title
    })
}

test.describe('site policy', () => {
    test('keeps both lists, applies exclusion before inclusion, and refreshes SPA pushState / back without reloading', async ({ configureProvider, context, extensionId, openFixturePage }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const page = await openFixturePage()
        await openCard(page)
        const options = await optionsPage(context, extensionId)
        await chooseSettingsRadio(sites(options), 'Selection translation mode', 'include')
        await expect(sites(options).getByRole('status')).toContainText('off on every page')
        await save(options)
        await expect(card(page)).toHaveCount(0)
        await clear(page)
        await selectElementText(page, '#para')
        await expect(trigger(page)).toHaveCount(0)

        await add(options, 'Site to allow', 'http://127.0.0.1:8000/pages', 'Add allowed site')
        await add(options, 'Site to exclude', '127.0.0.1/pages/private/*', 'Add')
        await save(options)
        await expect(sites(options).getByRole('list', { name: 'Excluded sites' }).locator('code')).toHaveText(['127.0.0.1/pages/private/*'])
        await openCard(page)
        await page.evaluate(() => history.pushState({}, '', '/pages/private/editor'))
        await expect(card(page)).toHaveCount(0)
        await clear(page)
        await selectElementText(page, '#para')
        await expect(trigger(page)).toHaveCount(0)
        const beforeBack = await waitForFramePolicyApplication(page, page.mainFrame(), extensionId)
        await page.evaluate(() => history.back())
        await expect(page).toHaveURL(/\/pages\/basic$/)
        await waitForFramePolicyApplication(page, page.mainFrame(), extensionId, { afterSerial: beforeBack.serial, enabled: true })
        await openCard(page)
        const beforeReplace = await waitForFramePolicyApplication(page, page.mainFrame(), extensionId)
        await page.evaluate(() => history.replaceState({}, '', '/pages/privately'))
        await expect(card(page)).toHaveCount(0)
        await waitForFramePolicyApplication(page, page.mainFrame(), extensionId, { afterSerial: beforeReplace.serial, enabled: true })
        await openCard(page)
        await chooseSettingsRadio(sites(options), 'Selection translation mode', 'exclude')
        await save(options)
        await expect(sites(options).getByRole('list', { name: 'Allowed sites' }).locator('code')).toHaveText(['127.0.0.1/pages'])
        await expect(sites(options).getByRole('list', { name: 'Excluded sites' }).locator('code')).toHaveText(['127.0.0.1/pages/private/*'])
    })

    test('pauses all open pages from the native menu handler, persists across reload and keeps explicit workspace translation usable', async ({ configureProvider, context, extensionId, openFixturePage, serviceWorker, server }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const page = await openFixturePage()
        const second = await openFixturePage('multiline')
        await openCard(page)
        await selectElementText(second, '#other')
        await expect(trigger(second)).toBeVisible()
        expect(await togglePause(serviceWorker)).toBe('Resume selection translation')
        await expect(card(page)).toHaveCount(0)
        await expect(trigger(second)).toHaveCount(0)
        const options = await optionsPage(context, extensionId)
        await expect(sites(options).getByRole('checkbox', { name: 'Pause selection translation everywhere' })).toBeChecked()
        await page.reload()
        await waitForFramePolicy(page, page.mainFrame(), extensionId, false)
        await selectElementText(page, '#para')
        await expect(trigger(page)).toHaveCount(0)

        const panel = await context.newPage()
        await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`)
        await panel.getByRole('textbox', { name: 'Original', exact: true }).fill('Manual translation during pause')
        await panel.getByRole('button', { name: 'Translate', exact: true }).click()
        await expect.poll(() => server.requests.length).toBeGreaterThan(1)
        expect(await togglePause(serviceWorker)).toBe('Pause selection translation')
        await expect(sites(options).getByRole('checkbox', { name: 'Pause selection translation everywhere' })).not.toBeChecked()
        await openCard(page)
    })

    test('uses site action and languages in actual requests, retries with new defaults and hands off the actual action', async ({ configureProvider, context, extensionId, openFixturePage, server }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const options = await optionsPage(context, extensionId)
        await add(options, 'Site for preferences', '127.0.0.1/pages', 'Add site preference')
        const preference = sites(options).getByRole('group', { name: '127.0.0.1/pages', exact: true })
        await choosePageSelect(preference.getByRole('combobox', { name: 'Source language', exact: true }), 'en')
        await choosePageSelect(preference.getByRole('combobox', { name: 'Target language', exact: true }), 'ja')
        await choosePageSelect(preference.getByRole('combobox', { name: 'Default action', exact: true }), 'analyze')
        await save(options)
        const page = await openFixturePage()
        await openCard(page)
        await expect(card(page)).toHaveAttribute('data-status', 'completed')
        await expect(card(page).locator('.ai-card__picker')).toHaveAttribute('data-value', 'analyze')
        const body = server.requests[0]?.body as { messages: { content: string }[] }
        expect(body.messages.map((item) => item.content).join('\n')).toContain('Japanese')
        await choosePageSelect(preference.getByRole('combobox', { name: 'Default action', exact: true }), 'summarize')
        await save(options)
        // An ordinary card stays open through the policy refresh and still gets the settings notice.
        await expect(card(page).getByText('Settings updated. Retry to use the latest configuration.')).toBeVisible()
        expect(server.requests).toHaveLength(1)
        await retryTranslation(card(page))
        await expect.poll(() => server.requests.length).toBe(2)
        await expect(card(page)).toHaveAttribute('data-status', 'completed')
        await expect(card(page).locator('.ai-card__picker')).toHaveAttribute('data-value', 'analyze')
        expect(server.requests).toHaveLength(2)

        const panel = await context.newPage()
        await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`)
        await keepPanelInTab(context)
        await card(page).getByRole('button', { name: 'Open in side panel', exact: true }).click()
        await expect(panel.getByRole('combobox', { name: 'To', exact: true })).toHaveAttribute("data-value", 'ja')
        await openTaskOptions(panel); await expect(panel.getByRole('combobox', { name: 'Action', exact: true })).toHaveAttribute("data-value", 'analyze')
    })

    test('closes a live control card when site input selections are disabled, while ordinary text still translates', async ({ configureProvider, context, extensionId, openFixturePage }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const page = await openFixturePage('editing')
        await selectControlText(page, '#ta', 7, 18)
        await expect(trigger(page)).toBeVisible()
        await trigger(page).click()
        await expect(card(page)).toBeVisible()
        // The trigger's selection is cleared by viewport changes, but the card still owns a revocable control target.
        await page.evaluate(() => window.dispatchEvent(new Event('scroll')))
        await expect(card(page)).toBeVisible()
        const options = await optionsPage(context, extensionId)
        await add(options, 'Site for preferences', '127.0.0.1/pages/editing', 'Add site preference')
        const preference = sites(options).getByRole('group', { name: '127.0.0.1/pages/editing', exact: true })
        await choosePageSelect(preference.getByRole('combobox', { name: 'Selections inside text fields', exact: true }), 'false')
        await save(options)
        await expect(card(page)).toHaveCount(0)
        const clock = await timerClock(page, extensionId, { delays: [0, 150], frames: true })
        await selectControlText(page, '#ta', 7, 18)
        await clock.runFor(400)
        await expect(trigger(page)).toHaveCount(0)
        await clock.dispose()
        await openCard(page, 'h1')
        await expect(card(page).getByRole('button', { name: 'Write at cursor', exact: true })).toHaveCount(0)
    })

    test('runs a custom site action in a control and falls back to Translate after the action is deleted', async ({ configureProvider, context, extensionId, openFixturePage, server }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const options = await optionsPage(context, extensionId)
        await options.getByRole('button', { name: 'Actions', exact: true }).click()
        await options.getByRole('button', { name: 'Add action', exact: true }).click()
        await options.getByRole('textbox', { name: 'Action name' }).fill('Site editor')
        await options.getByRole('textbox', { name: 'System template' }).fill('Answer in {{target}}.')
        await options.getByRole('textbox', { name: 'User template' }).fill('Site edit: {{text}}')
        await save(options)
        await openGeneralGroup(options, 'sites')
        await add(options, 'Site for preferences', '127.0.0.1/pages/editing', 'Add site preference')
        const preference = sites(options).getByRole('group', { name: '127.0.0.1/pages/editing', exact: true })
        await choosePageSelect(preference.getByRole('combobox', { name: 'Default action', exact: true }), { label: 'Site editor' })
        await choosePageSelect(preference.getByRole('combobox', { name: 'Target language', exact: true }), 'ja')
        await save(options)

        const page = await openFixturePage('editing')
        await selectControlText(page, '#ta', 7, 18)
        await expect(trigger(page)).toBeVisible()
        await trigger(page).click()
        await expect(card(page)).toHaveAttribute('data-status', 'completed')
        await expect(card(page).locator('.ai-card__picker')).toHaveAttribute('data-value', await pageSelectValue(preference.getByRole('combobox', { name: 'Default action', exact: true })))
        const body = server.requests[0]?.body as { messages: { role: string; content: string }[] }
        expect(body.messages).toEqual([{ role: 'system', content: 'Answer in Japanese.' }, { role: 'user', content: 'Site edit: hello world' }])
        await expect(card(page).getByRole('button', { name: 'Write at cursor', exact: true })).toBeEnabled()
        await options.getByRole('button', { name: 'Actions', exact: true }).click()
        await options.getByRole('button', { name: 'Delete action', exact: true }).click()
        await save(options)
        await retryTranslation(card(page))
        await expect(card(page)).toHaveAttribute('data-status', 'completed')
        await expect(card(page).locator('.ai-card__picker')).toHaveAttribute('data-value', 'translate')
        await openGeneralGroup(options, 'sites')
        await expect(preference.getByRole('combobox', { name: 'Default action', exact: true })).toHaveAttribute("data-value", '')
        await expect(preference.getByRole('combobox', { name: 'Target language', exact: true })).toHaveAttribute("data-value", 'ja')
    })

    test('keeps site settings in JSON backup and renders IDN / path preferences in Chinese dark 320px', async ({ configureProvider, context, extensionId }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const options = await optionsPage(context, extensionId)
        await add(options, 'Site to allow', 'https://例子.测试/docs/*', 'Add allowed site')
        await add(options, 'Site for preferences', 'https://例子.测试/docs/*', 'Add site preference')
        const preference = sites(options).getByRole('group').filter({ hasText: 'xn--fsqu00a' })
        await choosePageSelect(preference.getByRole('combobox', { name: 'Default action', exact: true }), 'analyze')
        await save(options)
        await chooseGeneralGroup(options, 'data')
        const data = options.getByRole('region', { name: 'Backup & sync', exact: true })
        const [download] = await Promise.all([options.waitForEvent('download'), data.getByRole('button', { name: 'Export backup', exact: true }).click()])
        const backupText = readFileSync(await download.path(), 'utf8')
        expect(backupText).toContain('xn--fsqu00a.xn--0zwm56d/docs/*')
        expect(backupText).toContain('"actionId": "analyze"')
        await options.evaluate(async () => { const result = await chrome.storage.local.get('settings'); const settings = result.settings as Record<string, unknown>; await chrome.storage.local.set({ settings: { ...settings, appearance: { theme: 'dark', language: 'zh-CN', fontSize: 'default', density: 'comfortable', accentColor: null } } }) })
        await options.setViewportSize({ width: 320, height: 800 })
        await expect(options.locator('html')).toHaveAttribute('lang', 'zh-CN')
        await chooseGeneralGroup(options, 'sites')
        await expect(options.getByRole('region', { name: '站点设置', exact: true })).toBeVisible()
        const section = options.getByRole('region', { name: '站点设置', exact: true })
        await section.scrollIntoViewIfNeeded()
        await expect(section.getByText('例子.测试/docs/*', { exact: true }).first()).toBeVisible()
        expect(await options.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
        await section.screenshot({ path: test.info().outputPath('sites-zh-dark-320.png') })
        await options.setViewportSize({ width: 1100, height: 900 })
        await options.evaluate(async () => { const result = await chrome.storage.local.get('settings'); const settings = result.settings as Record<string, unknown>; await chrome.storage.local.set({ settings: { ...settings, appearance: { theme: 'light', language: 'en', fontSize: 'default', density: 'comfortable', accentColor: null } } }) })
        await expect(sites(options)).toBeVisible()
        await sites(options).screenshot({ path: test.info().outputPath('sites-en-light.png') })
    })
})
