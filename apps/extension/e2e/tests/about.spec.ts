import type { Settings } from '@limid/contracts'
import type { BrowserContext, Page } from '@playwright/test'
import { cutFocusRing, expectAccessible } from '../fixtures/accessibility'
import { card, expect, selectElementText, test, trigger } from '../fixtures/extension'
import { openGeneralGroup } from '../fixtures/options-navigation'

/** What did not work can be copied for a report, without anything private in it. */
async function openAbout(context: BrowserContext, extensionId: string): Promise<Page> {
    const page = await context.newPage()
    await page.goto(`chrome-extension://${extensionId}/options.html`)
    await openGeneralGroup(page, 'about')
    return page
}
const report = (page: Page) => page.locator('.diagnostic-report pre')
const show = (page: Page) => page.getByRole('button', { name: /^(Show|查看)$/ })
const copy = (page: Page) => page.getByRole('button', { name: /^(Copy|复制)$/ })
const copied = async (page: Page): Promise<string> => (await page.evaluate(() => navigator.clipboard.readText())).replaceAll('\r\n', '\n')

test('a failed translation, request and interface can be copied without text, key, address or model', async ({ configureProvider, context, extensionId, openFixturePage, serviceWorker }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    await configureProvider({ apiKey: 'sk-401' })
    const about = await openAbout(context, extensionId)
    await expect(about.getByText('Nothing recorded so far.')).toBeVisible()
    await expect(report(about)).toBeHidden()

    const page = await openFixturePage()
    await selectElementText(page, '#para')
    const text = await page.locator('#para').innerText()
    await trigger(page).click()
    await expect(card(page)).toHaveAttribute('data-status', 'failed')

    // The open page follows by itself.
    await about.bringToFront()
    await expect(about.getByText(/^Entries now: \d+$/)).toBeVisible()
    await show(about).click()
    await expect(report(about)).toContainText(/translation\.failed AUTH_INVALID .*HTTP 401 openai-chat \d+ ms/)

    // A request the worker refuses, and an error nothing in the page catches.
    await about.evaluate(() => chrome.runtime.sendMessage({ version: 1, type: 'management.catalog.save', payload: { private: 'Private words' } }))
    await expect(report(about)).toContainText('management.catalog.save.failed CONFIG_INVALID catalog-invalid')
    await about.evaluate(() => { queueMicrotask(() => { throw new TypeError('Private words') }) })
    await expect(report(about)).toContainText('interface.failed options,TypeError')

    await copy(about).click()
    await expect(about.getByRole('button', { name: 'Copied', exact: true })).toBeVisible()
    const clipboard = await copied(about)
    expect(clipboard).toBe(await report(about).textContent())
    expect(clipboard).toContain(`Limid ${await serviceWorker.evaluate(() => chrome.runtime.getManifest().version)}\n`)
    const provider = await about.evaluate(async () => {
        const { settings }: { settings: Settings } = await chrome.storage.local.get('settings')
        return settings.providers[0]!
    })
    for (const secret of ['Private', text, provider.name, new URL(provider.baseUrl).host, provider.apiKey, provider.defaultModelId, new URL(page.url()).host]) {
        expect(secret).not.toBe('')
        expect(clipboard).not.toContain(secret)
    }
})

for (const { language, theme, fontSize, width, height } of [
    { language: 'en', theme: 'light', fontSize: 'default', width: 1280, height: 860 },
    { language: 'zh-CN', theme: 'dark', fontSize: 'default', width: 1280, height: 860 },
    { language: 'zh-CN', theme: 'light', fontSize: 'large', width: 360, height: 720 },
] as const) {
    test(`the page is readable, accessible and works from the keyboard (${language}, ${theme}, ${width}px)`, async ({ configureProvider, context, extensionId, serviceWorker }, info) => {
        await configureProvider({ apiKey: 'sk-ok', language, theme, fontSize })
        const page = await openAbout(context, extensionId)
        await page.setViewportSize({ width, height })
        await page.screenshot({ path: info.outputPath('empty.png') })
        await serviceWorker.evaluate(() => chrome.storage.session.set({ diagnostics: Array.from({ length: 30 }, (_, index) => ({
            at: Date.UTC(2026, 11, 27, 10, index), text: 'translation.failed AUTH_INVALID auth-invalid HTTP 401 openai-chat', ms: 812, ...(index % 7 === 0 ? { count: 12 } : {}),
        })) }))
        await show(page).focus()
        await page.keyboard.press('Enter')
        await expect(report(page)).toBeVisible()
        await expectAccessible(page, info, { surface: 'options', locale: language, theme, state: 'diagnostics shown' })
        await page.keyboard.press('Tab')
        await expect(copy(page)).toBeFocused()
        expect(await cutFocusRing(page)).toEqual([])
        await page.keyboard.press('Tab')
        await expect(report(page)).toBeFocused()
        expect(await cutFocusRing(page)).toEqual([])
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)
        await page.screenshot({ path: info.outputPath('shown.png') })
        const links = await page.locator('[data-settings-panel="about"] a').evaluateAll((items) => items.map((item) => (item as HTMLAnchorElement).href))
        expect(links).toEqual([expect.stringMatching(language === 'en' ? /\/PRIVACY\.md$/ : /\/PRIVACY\.zh-CN\.md$/), expect.stringMatching(/\/issues$/)])
        await openGeneralGroup(page, 'privacy')
        await page.screenshot({ path: info.outputPath('privacy.png') })
    })
}
