import type { AppearanceSettings, Settings } from '@limid/contracts'
import type { BrowserContext, Page } from '@playwright/test'
import { expect, test } from '../fixtures/extension'
import { cleanupSettingsReplies, installSettingsReplies, releaseSettingsReply, waitSettingsReply } from '../fixtures/settings-replies'

/** The settings page and the side panel open in the saved look. */
const PAGES = {
    options: { path: 'options.html', request: 'management.settings.get', ready: '.settings-panels' },
    panel: { path: 'sidepanel.html', request: 'workbench.settings.get', ready: '#workbench-input' },
} as const
type Surface = keyof typeof PAGES
const READS = [1, 2] as const
interface Look { lang: string; theme: string | null; fontSize: string | null; density: string | null; accent: string | null; tint: string; background: string; heading: string }
type Recorder = typeof globalThis & { __looks: Look[] }

/** Every look a frame could show, from the first moment the page has a body. */
async function recordLooks(page: Page): Promise<void> {
    await page.addInitScript(() => {
        const looks: Look[] = (globalThis as Recorder).__looks = []
        const read = (): void => {
            if (!document.body) return
            const html = document.documentElement
            const look = { lang: html.lang, theme: html.getAttribute('data-theme'), fontSize: html.getAttribute('data-font-size'), density: html.getAttribute('data-density'),
                accent: html.getAttribute('data-accent'), tint: html.style.getPropertyValue('--ui-tint-dark'), background: getComputedStyle(document.body).backgroundColor, heading: document.querySelector('h1')?.textContent ?? '' }
            const last = looks.at(-1)
            if (!last || JSON.stringify(last) !== JSON.stringify(look)) looks.push(look)
        }
        new MutationObserver(read).observe(document, { subtree: true, childList: true, attributes: true })
        const frame = (): void => { read(); requestAnimationFrame(frame) }
        requestAnimationFrame(frame)
    })
}
const looks = (page: Page): Promise<Look[]> => page.evaluate(() => (globalThis as Recorder).__looks)
const url = (extensionId: string, surface: Surface): string => `chrome-extension://${extensionId}/${PAGES[surface].path}`

/** Changes the stored settings the way another page would, with no page of the extension open to notice. */
async function store(context: BrowserContext, appearance: AppearanceSettings): Promise<void> {
    await context.serviceWorkers()[0]!.evaluate(async (appearance) => {
        const { settings } = await chrome.storage.local.get<{ settings: Settings }>('settings')
        await chrome.storage.local.set({ settings: { ...settings, revision: settings.revision + 1, appearance } })
    }, appearance)
}
/** One ordinary visit reads the settings and leaves the copy behind. */
async function visit(context: BrowserContext, extensionId: string, surface: Surface): Promise<Page> {
    const page = await context.newPage()
    await page.goto(url(extensionId, surface))
    await expect(page.locator(PAGES[surface].ready)).toBeVisible()
    return page
}
async function openHeld(context: BrowserContext, extensionId: string, surface: Surface): Promise<Page> {
    const page = await context.newPage()
    // The e2e build runs React's development mode, which reads the settings twice.
    await installSettingsReplies(page, READS.map(() => ({ type: PAGES[surface].request, outcome: 'success' as const })))
    await recordLooks(page)
    await page.goto(url(extensionId, surface))
    for (const read of READS) await waitSettingsReply(page, read)
    await expect(page.locator(PAGES[surface].ready)).toHaveCount(0)
    return page
}
async function release(page: Page): Promise<void> { for (const read of READS) await releaseSettingsReply(page, read) }
const closePages = async (context: BrowserContext): Promise<void> => { const keep = await context.newPage(); for (const page of context.pages()) if (page !== keep) await page.close() }

const dark: AppearanceSettings = { theme: 'dark', language: 'zh-CN', fontSize: 'large', density: 'compact', accentColor: '#aa00ff', backgroundTint: '#f9a8d4' }
const light: AppearanceSettings = { theme: 'light', language: 'en', fontSize: 'default', density: 'comfortable', accentColor: null }

for (const [name, browser, saved] of [
    ['an English light browser with a Chinese dark extension', { locale: 'en-US', colorScheme: 'light' }, dark],
    ['a Chinese dark browser with an English light extension', { locale: 'zh-CN', colorScheme: 'dark' }, light],
] as const) {
    test.describe(name, () => {
        test.use(browser)
        for (const surface of ['options', 'panel'] as const) test(`${surface} shows the saved look before and after the settings arrive`, async ({ configureProvider, context, extensionId }) => {
            await configureProvider({ apiKey: 'sk-ok' })
            await closePages(context)
            await store(context, saved)
            await (await visit(context, extensionId, surface)).close()

            const page = await openHeld(context, extensionId, surface)
            const expected = { lang: saved.language, theme: saved.theme, fontSize: saved.fontSize, density: saved.density, accent: saved.accentColor ? 'custom' : null, tint: saved.backgroundTint ?? '' }
            const before = await looks(page)
            expect(before.length).toBeGreaterThan(0)
            for (const look of before) expect(look).toMatchObject(expected)

            await release(page)
            await expect(page.locator(PAGES[surface].ready)).toBeVisible()
            const all = await looks(page)
            for (const look of all) expect(look).toMatchObject(expected)
            // One background from the empty page to the finished one, and one language in the heading. The body is
            // transparent only until the stylesheets in the head have loaded, and Chrome paints nothing before that.
            expect(new Set(all.map(look => look.background).filter(background => background !== 'rgba(0, 0, 0, 0)')).size).toBe(1)
            expect(new Set(all.map(look => look.heading).filter(Boolean)).size).toBe(1)
            await cleanupSettingsReplies(page)
        })
    })
}

test.describe('the copy is only for display', () => {
    test.use({ locale: 'en-US', colorScheme: 'light' })
    for (const surface of ['options', 'panel'] as const) test(`${surface} replaces an outdated copy with the settings`, async ({ configureProvider, context, extensionId }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        await closePages(context)
        await store(context, dark)
        await (await visit(context, extensionId, surface)).close()
        await store(context, light)

        const page = await openHeld(context, extensionId, surface)
        await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
        await release(page)
        await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
        await expect(page.locator('html')).toHaveAttribute('lang', 'en')
        await cleanupSettingsReplies(page)
        await page.close()

        const next = await openHeld(context, extensionId, surface)
        for (const look of await looks(next)) expect(look).toMatchObject({ lang: 'en', theme: 'light', accent: null })
        await cleanupSettingsReplies(next)
        expect(await next.evaluate(async () => (await chrome.storage.local.get<{ settings: Settings }>('settings')).settings.appearance)).toEqual(light)
    })

    test('a preview on the settings page never reaches the side panel before Save', async ({ configureProvider, context, extensionId }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        await closePages(context)
        await store(context, light)
        const options = await visit(context, extensionId, 'options')
        await options.getByRole('button', { name: 'Appearance', exact: true }).click()
        await options.getByRole('radio', { name: /^Dark/ }).click()
        await expect(options.locator('html')).toHaveAttribute('data-theme', 'dark')
        const early = await openHeld(context, extensionId, 'panel')
        for (const look of await looks(early)) expect(look.theme).toBe('light')
        await cleanupSettingsReplies(early)
        await early.close()

        await options.bringToFront()
        await options.getByRole('button', { name: 'Save changes', exact: true }).click()
        await expect(options.locator('.save-state')).toHaveText('Saved')
        const later = await openHeld(context, extensionId, 'panel')
        for (const look of await looks(later)) expect(look.theme).toBe('dark')
        await cleanupSettingsReplies(later)
    })

    test('System keeps following the browser, and a damaged copy still opens the page', async ({ configureProvider, context, extensionId }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        await closePages(context)
        await store(context, { ...light, theme: 'system', language: 'auto' })
        await (await visit(context, extensionId, 'options')).close()
        const page = await openHeld(context, extensionId, 'options')
        for (const look of await looks(page)) expect(look).toMatchObject({ lang: 'en', theme: null })
        const background = await page.locator('body').evaluate(node => getComputedStyle(node).backgroundColor)
        await page.emulateMedia({ colorScheme: 'dark' })
        await expect(page.locator('body')).not.toHaveCSS('background-color', background)
        await page.evaluate(() => localStorage.setItem('appearance', '{"theme":"dark"'))
        await cleanupSettingsReplies(page)
        await page.close()

        const damaged = await openHeld(context, extensionId, 'options')
        for (const look of await looks(damaged)) expect(look).toMatchObject({ lang: 'en', theme: null })
        await release(damaged)
        await expect(damaged.locator('.settings-panels')).toBeVisible()
        expect(await damaged.evaluate(() => JSON.parse(localStorage.getItem('appearance')!) as unknown)).toEqual({ ...light, theme: 'system', language: 'auto' })
        await cleanupSettingsReplies(damaged)
    })
})
