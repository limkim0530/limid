import { openGeneralGroup } from '../fixtures/options-navigation'
import type { Settings } from '@limid/contracts'
import type { BrowserContext, Locator, Page } from '@playwright/test'
import { card, expect, selectElementText, test, trigger } from '../fixtures/extension'
import { configureWordHover, hoverWord, openWordPanel, translateWordParent, wordPopup } from '../fixtures/word-hover'

/**
 * Theme settings. Colours are asserted as computed backgrounds of the
 * token-driven elements, so a test fails if either dark block (explicit or
 * system) stops matching the light one's structure.
 */
const PAGE_BG = { light: 'rgb(237, 241, 248)', dark: 'rgb(16, 19, 26)' }
const PANEL_BG = { light: 'rgb(237, 241, 248)', dark: 'rgb(16, 19, 26)' }
const TRIGGER_BG = { light: 'rgba(255, 255, 255, 0.88)', dark: 'rgba(20, 25, 36, 0.88)' }
const CARD_BG = { light: 'rgba(255, 255, 255, 0.88)', dark: 'rgba(20, 25, 36, 0.88)' }

async function openSettings(context: BrowserContext, extensionId: string): Promise<Page> {
    const page = await context.newPage()
    await page.goto(`chrome-extension://${extensionId}/options.html`)
    await expect(page.getByRole('button', { name: 'Add provider', exact: true })).toBeVisible()
    await openGeneralGroup(page, 'appearance')
    await expect(page.getByRole('radiogroup', { name: 'Theme' })).toBeVisible()
    return page
}

async function saveSettings(page: Page): Promise<void> {
    const button = page.getByRole('button', { name: 'Save changes', exact: true })
    await button.click()
    await expect(button).toBeDisabled()
    await expect(page.locator('.save-state').filter({ hasText: /^Saved$/ })).toBeVisible()
}

async function openWorkspace(context: BrowserContext, extensionId: string, colorScheme?: 'light' | 'dark'): Promise<Page> {
    const page = await context.newPage()
    if (colorScheme) await page.emulateMedia({ colorScheme })
    await page.goto(`chrome-extension://${extensionId}/sidepanel.html`)
    await expect(page.getByRole('textbox', { name: 'Original' })).toBeVisible()
    return page
}

const html = (page: Page) => page.locator('html')
const body = (page: Page) => page.locator('body')
const cardHost = (page: Page) => page.locator('limid-quick-ui')
const triggerHost = (page: Page) => page.locator('limid-trigger')
const themeRadio = (page: Page, name: 'System' | 'Light' | 'Dark') => page.getByRole('radio', { name: new RegExp('^' + name) })

/** See site-rules.spec.ts: collapse the old selection on the margin first, or the next drag moves text instead. */
async function clearSelection(page: Page): Promise<void> {
    await page.mouse.click(5, 5)
    await expect.poll(() => page.evaluate(() => document.getSelection()?.isCollapsed ?? true)).toBe(true)
}

test.describe('theme settings', () => {
    test('choosing Dark previews on the settings page, and after Save the side panel, trigger and card follow', async ({ configureProvider, context, extensionId, openFixturePage }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const options = await openSettings(context, extensionId)
        await expect(html(options)).not.toHaveAttribute('data-theme')
        await expect(body(options)).toHaveCSS('background-color', PAGE_BG.light)
        await expect(themeRadio(options, 'System')).toBeChecked()

        await themeRadio(options, 'Dark').click()
        await expect(html(options)).toHaveAttribute('data-theme', 'dark')
        await expect(body(options)).toHaveCSS('background-color', PAGE_BG.dark)
        await expect(options.getByText('Unsaved changes')).toBeVisible()
        await saveSettings(options)

        const panel = await openWorkspace(context, extensionId)
        await expect(html(panel)).toHaveAttribute('data-theme', 'dark')
        await expect(body(panel)).toHaveCSS('background-color', PANEL_BG.dark)

        const page = await openFixturePage()
        await selectElementText(page, '#para')
        await expect(trigger(page)).toBeVisible()
        await expect(triggerHost(page)).toHaveAttribute('data-theme', 'dark')
        await expect(trigger(page)).toHaveCSS('background-color', TRIGGER_BG.dark)
        await trigger(page).click()
        await expect(card(page)).toBeVisible()
        await expect(cardHost(page)).toHaveAttribute('data-theme', 'dark')
        await expect(card(page)).toHaveCSS('background-color', CARD_BG.dark)
    })

    test('System follows a dark system preference; Light overrides it everywhere', async ({ configureProvider, context, extensionId, openFixturePage }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const page = await openFixturePage()
        await page.emulateMedia({ colorScheme: 'dark' })
        await selectElementText(page, '#para')
        await expect(trigger(page)).toBeVisible()
        await expect(triggerHost(page)).not.toHaveAttribute('data-theme')
        await expect(trigger(page)).toHaveCSS('background-color', TRIGGER_BG.dark)
        await trigger(page).click()
        await expect(card(page)).toHaveCSS('background-color', CARD_BG.dark)
        await page.keyboard.press('Escape')
        await expect(card(page)).toHaveCount(0)

        const options = await openSettings(context, extensionId)
        await options.emulateMedia({ colorScheme: 'dark' })
        await expect(body(options)).toHaveCSS('background-color', PAGE_BG.dark)
        await themeRadio(options, 'Light').click()
        await expect(html(options)).toHaveAttribute('data-theme', 'light')
        await expect(body(options)).toHaveCSS('background-color', PAGE_BG.light)
        await saveSettings(options)

        const panel = await openWorkspace(context, extensionId, 'dark')
        await expect(html(panel)).toHaveAttribute('data-theme', 'light')
        await expect(body(panel)).toHaveCSS('background-color', PANEL_BG.light)

        // Opening the card removed the trigger; select again to see it in the new theme.
        await clearSelection(page)
        await selectElementText(page, '#para')
        await expect(trigger(page)).toBeVisible()
        await expect(triggerHost(page)).toHaveAttribute('data-theme', 'light')
        await expect(trigger(page)).toHaveCSS('background-color', TRIGGER_BG.light)
        await trigger(page).click()
        await expect(card(page)).toBeVisible()
        await expect(cardHost(page)).toHaveAttribute('data-theme', 'light')
        await expect(card(page)).toHaveCSS('background-color', CARD_BG.light)
    })

    test('an open card and the trigger switch theme without a reload, and switch back', async ({ configureProvider, context, extensionId, openFixturePage }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const page = await openFixturePage()
        await selectElementText(page, '#para')
        await trigger(page).click()
        await expect(card(page)).toBeVisible()
        await expect(card(page)).toHaveCSS('background-color', CARD_BG.light)

        const options = await openSettings(context, extensionId)
        await themeRadio(options, 'Dark').click()
        await saveSettings(options)
        await expect(cardHost(page)).toHaveAttribute('data-theme', 'dark')
        await expect(card(page)).toHaveCSS('background-color', CARD_BG.dark)
        // The trigger is gone while the card is open; it comes back in the new theme on the next selection.
        await page.keyboard.press('Escape')
        await expect(card(page)).toHaveCount(0)
        await clearSelection(page)
        await selectElementText(page, '#para')
        await expect(trigger(page)).toBeVisible()
        await expect(triggerHost(page)).toHaveAttribute('data-theme', 'dark')
        await expect(trigger(page)).toHaveCSS('background-color', TRIGGER_BG.dark)
        await trigger(page).click()
        await expect(card(page)).toHaveCSS('background-color', CARD_BG.dark)

        await themeRadio(options, 'System').click()
        await saveSettings(options)
        await expect(cardHost(page)).not.toHaveAttribute('data-theme')
        await expect(card(page)).toHaveCSS('background-color', CARD_BG.light)
        await page.keyboard.press('Escape')
        await clearSelection(page)
        await selectElementText(page, '#para')
        await expect(trigger(page)).toBeVisible()
        await expect(triggerHost(page)).not.toHaveAttribute('data-theme')
        await expect(trigger(page)).toHaveCSS('background-color', TRIGGER_BG.light)
    })

    test('a stored theme applies from the first page load; page bundles carry no Appearance copy and permissions match the current contract', async ({ configureProvider, context, extensionId, openFixturePage }) => {
        await configureProvider({ apiKey: 'sk-ok', theme: 'dark' })
        const page = await openFixturePage()
        await selectElementText(page, '#para')
        await expect(trigger(page)).toBeVisible()
        await expect(trigger(page)).toHaveCSS('background-color', TRIGGER_BG.dark)

        const inspector = await context.newPage()
        for (const file of ['content-scripts/content.js', 'quick-ui.js']) {
            await inspector.goto(`chrome-extension://${extensionId}/${file}`)
            const source = await inspector.locator('body').innerText()
            expect(source.length).toBeGreaterThan(1000)
            expect(source).not.toContain('Follow the system setting')
            expect(source).not.toContain('High contrast follows your system')
        }
        await inspector.goto(`chrome-extension://${extensionId}/manifest.json`)
        const manifest = JSON.parse(await inspector.locator('body').innerText()) as { permissions: string[] }
        expect([...manifest.permissions].sort()).toEqual(['alarms', 'contextMenus', 'scripting', 'sidePanel', 'storage', 'webNavigation'])
    })
})

test.describe('scrollbars', () => {
    const LIGHT = 'color(srgb 0.321569 0.372549 0.458824 / 0.75) rgba(0, 0, 0, 0)', DARK = 'color(srgb 0.647059 0.690196 0.760784 / 0.75) rgba(0, 0, 0, 0)'
    const expectThin = async (area: Locator, color: string): Promise<void> => {
        await expect(area).toHaveCSS('scrollbar-width', 'thin')
        await expect(area).toHaveCSS('scrollbar-color', color)
    }

    test('the extension pages and the word card have thin ones in the theme color, and forced colors keep those of the system', async ({ configureProvider, context, extensionId }) => {
        await configureProvider({ apiKey: 'sk-hover', theme: 'dark', language: 'en' })
        const options = await configureWordHover(context, extensionId)
        await expectThin(options.locator('.settings-content-scroll'), DARK)
        await options.emulateMedia({ forcedColors: 'active' })
        await expect(options.locator('.settings-content-scroll')).toHaveCSS('scrollbar-color', 'auto')

        const panel = await openWordPanel(context, extensionId)
        await expectThin(panel.getByRole('textbox', { name: 'Original' }), DARK)
        // A drop-down list has arrows instead of a scrollbar.
        await panel.getByRole('combobox', { name: 'From', exact: true }).click()
        await expect(panel.locator('[data-radix-select-viewport]')).toHaveCSS('scrollbar-width', 'none')
        await panel.keyboard.press('Escape')
        await translateWordParent(panel); await hoverWord(panel, panel.locator('.translation-result'))
        await expectThin(wordPopup(panel), DARK)
    })

    test('the card has thin ones without changing those of the web page', async ({ configureProvider, openFixturePage }) => {
        await configureProvider({ apiKey: 'sk-ok', theme: 'light', language: 'en' })
        const page = await openFixturePage()
        await selectElementText(page, '#para'); await trigger(page).click()
        await expect(card(page)).toHaveAttribute('data-status', 'completed')
        for (const area of ['.ai-card__reading', 'textarea']) await expectThin(card(page).locator(area), LIGHT)
        await expect(page.locator('html')).toHaveCSS('scrollbar-width', 'auto')
        await expect(page.locator('html')).toHaveCSS('scrollbar-color', 'auto')
    })
})

test.describe('card opacity', () => {
    test('the slider changes the open card and the word card after Save, and the default stores nothing', async ({ configureProvider, context, extensionId, openFixturePage }) => {
        await configureProvider({ apiKey: 'sk-ok', theme: 'light', language: 'en', quickCard: { startPinned: true } })
        const page = await openFixturePage()
        await selectElementText(page, '#para'); await trigger(page).click()
        await expect(card(page)).toHaveAttribute('data-status', 'completed')
        await expect(card(page)).toHaveCSS('background-color', CARD_BG.light)

        const options = await openSettings(context, extensionId)
        const slider = options.getByRole('slider', { name: 'Card opacity', exact: true })
        const stored = () => options.evaluate(async () => (await chrome.storage.local.get<{ settings: Settings }>('settings')).settings.appearance.cardOpacity ?? null)
        await expect(slider).toHaveValue('88')
        await slider.press('Home'); await expect(slider).toHaveValue('70')
        await saveSettings(options)
        expect(await stored()).toBe(70)

        // The pinned card follows without a new translation. Its menu lies on text, so it keeps its own opacity.
        await expect(card(page)).toHaveCSS('background-color', 'rgba(255, 255, 255, 0.7)')
        await card(page).locator('.ai-card__picker').click()
        await expect(card(page).locator('.ai-card__menu')).toHaveCSS('background-color', 'rgba(255, 255, 255, 0.94)')
        await page.keyboard.press('Escape')
        const cdp = await context.newCDPSession(page), reduce = (value: string) => cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-transparency', value }] })
        await reduce('reduce'); await expect(card(page)).toHaveCSS('background-color', 'rgb(255, 255, 255)')
        await reduce(''); await expect(card(page)).toHaveCSS('background-color', 'rgba(255, 255, 255, 0.7)')

        await slider.press('End'); await saveSettings(options)
        await expect(card(page)).toHaveCSS('background-color', 'rgb(255, 255, 255)')
        for (let step = 0; step < 12; step += 1) await slider.press('ArrowLeft')
        await expect(slider).toHaveValue('88')
        await saveSettings(options)
        expect(await stored()).toBeNull()
        await expect(card(page)).toHaveCSS('background-color', CARD_BG.light)
    })

    test('the word card of the side panel has the saved opacity', async ({ configureProvider, context, extensionId }) => {
        await configureProvider({ apiKey: 'sk-hover', theme: 'dark', language: 'en' })
        const options = await configureWordHover(context, extensionId)
        await options.evaluate(async () => {
            const { settings } = await chrome.storage.local.get<{ settings: Settings }>('settings')
            await chrome.storage.local.set({ settings: { ...settings, revision: settings.revision + 1, appearance: { ...settings.appearance, cardOpacity: 76 } } })
        })
        const panel = await openWordPanel(context, extensionId)
        await translateWordParent(panel); await hoverWord(panel, panel.locator('.translation-result'))
        await expect(wordPopup(panel)).toHaveCSS('background-color', 'rgba(20, 25, 36, 0.76)')
    })
})
