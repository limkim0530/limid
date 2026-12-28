import type { Settings } from '@limid/contracts'
import type { BrowserContext, Page } from '@playwright/test'
import { optionsMessages } from '../../src/i18n/messages/options'
import { card, expect, resizeViewport, selectElementText, test, trigger } from '../fixtures/extension'
import { openGeneralGroup } from '../fixtures/options-navigation'
import { chooseThemePart, chooseThemePreset, editThemeColor, themeColorDot, themeColorPopover, themeColorTrigger } from '../fixtures/theme-color'

/** One control for the accent and the second background color. */
async function appearance(context: BrowserContext, extensionId: string): Promise<Page> {
    const page = await context.newPage()
    await page.goto(`chrome-extension://${extensionId}/options.html`)
    await openGeneralGroup(page, 'appearance')
    return page
}
const saved = (page: Page) => page.evaluate(async () => ((await chrome.storage.local.get('settings')).settings as Settings).appearance)
const tint = (page: Page) => page.locator('html').evaluate(html => html.style.getPropertyValue('--ui-tint-dark'))
const background = (page: Page, selector: string) => page.locator(selector).evaluate(node => getComputedStyle(node).backgroundImage)
const save = async (page: Page) => { await page.locator('.save-area button.primary').click(); await expect(page.locator('.save-area button.primary')).toBeDisabled() }
const area = (page: Page) => themeColorPopover(page).getByRole('slider', { name: optionsMessages.en['colorPicker.area'], exact: true })

test('both colors change the settings page at once and the open side panel after Save, but never a web page card', async ({ configureProvider, context, extensionId, openFixturePage, server }, info) => {
    await configureProvider({ apiKey: 'sk-ok', language: 'en', theme: 'light' })
    const page = await appearance(context, extensionId), before = await saved(page)
    const panel = await context.newPage()
    await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`)
    await expect(panel.locator('#workbench-input')).toBeVisible()
    const defaults = { page: await background(page, '.settings-shell'), panel: await background(panel, 'main') }

    await chooseThemePreset(page, 'red')
    await expect(page.locator('.appearance-color-value')).toHaveText('Red')
    expect(await tint(page)).toBe('#fdba74')
    const matched = await background(page, '.settings-shell')
    expect(matched).not.toBe(defaults.page)
    await editThemeColor(page, async popover => {
        const match = popover.getByRole('button', { name: optionsMessages.en['appearance.backgroundTint.match'], exact: true })
        await chooseThemePart(popover, 'tint')
        await expect(match).toHaveCount(0)
        await popover.locator('.color-code input').fill('#bbe67a')
        await expect(match).toBeVisible()
        await page.screenshot({ path: info.outputPath('custom-tint.png') })
    })
    expect(await themeColorDot(page)).toEqual({ accent: 'rgb(200, 30, 46)', tint: 'rgb(187, 230, 122)' })
    expect(await background(page, '.settings-shell')).not.toBe(matched)
    expect(await saved(page)).toEqual(before)
    expect(await background(panel, 'main')).toBe(defaults.panel)

    await save(page)
    expect(await saved(page)).toEqual({ ...before, accentColor: '#c81e2e', backgroundTint: '#bbe67a' })
    await expect.poll(() => tint(panel)).toBe('#bbe67a')
    expect(await background(panel, 'main')).not.toBe(defaults.panel)
    await panel.screenshot({ path: info.outputPath('panel-custom-tint.png') })

    const web = await openFixturePage()
    await selectElementText(web, '#para')
    await trigger(web).click()
    await expect(card(web)).toHaveAttribute('data-status', 'completed')
    const host = web.locator('limid-quick-ui')
    await expect(host).toHaveAttribute('data-accent', 'custom')
    await expect(host).not.toHaveAttribute('data-tint')
    expect(await host.evaluate(node => (node as HTMLElement).style.getPropertyValue('--ui-tint-light'))).toBe('')

    await editThemeColor(page, async popover => {
        await chooseThemePart(popover, 'tint')
        await popover.getByRole('button', { name: optionsMessages.en['appearance.backgroundTint.match'], exact: true }).click()
        await expect(popover).toContainText(optionsMessages.en['appearance.backgroundTint.auto'])
    })
    await chooseThemePreset(page, 'default')
    await save(page)
    expect(await saved(page)).toEqual(before)
    await expect(panel.locator('html')).not.toHaveAttribute('data-tint')
    expect({ page: await background(page, '.settings-shell'), panel: await background(panel, 'main') }).toEqual(defaults)
    expect(server.requests).toHaveLength(1)
})

test('the whole control works from the keyboard and closes when the focus leaves it', async ({ configureProvider, context, extensionId }, info) => {
    await configureProvider({ apiKey: 'sk-ok', language: 'en', theme: 'light' })
    const page = await appearance(context, extensionId), before = await saved(page), popover = themeColorPopover(page)
    const preset = (id: string) => popover.locator(`input[name="theme-preset"][value="${id}"]`)
    await page.getByRole('radio', { name: optionsMessages.en['appearance.density.comfortable'], exact: true }).focus()
    await page.keyboard.press('Tab')
    await expect(themeColorTrigger(page)).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(preset('default')).toBeFocused()
    await page.keyboard.press('ArrowRight')
    await expect(preset('indigo')).toBeChecked()
    await expect(popover.locator('.theme-preset').nth(1)).toHaveCSS('outline-width', '2px')
    await page.screenshot({ path: info.outputPath('keyboard-preset.png') })
    await page.keyboard.press('Tab')
    await expect(popover.locator('input[name="theme-color-part"][value="accent"]')).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(area(page)).toBeFocused()
    await expect(area(page)).toHaveCSS('outline-width', '2px')
    const start = await area(page).getAttribute('aria-valuetext')
    await page.keyboard.press('Shift+ArrowDown')
    await expect(area(page)).not.toHaveAttribute('aria-valuetext', start!)
    await page.keyboard.press('Tab')
    const hue = popover.getByRole('slider', { name: optionsMessages.en['colorPicker.hue'], exact: true })
    await expect(hue).toBeFocused()
    const degrees = Number(await hue.inputValue())
    await page.keyboard.press('ArrowRight')
    await expect(hue).toHaveValue(String(degrees + 1))
    await page.keyboard.press('Tab')
    const code = popover.getByRole('textbox', { name: optionsMessages.en['colorPicker.code'], exact: true })
    await expect(code).toBeFocused()
    await code.fill('#12')
    await expect(code).toHaveAttribute('aria-invalid', 'true')
    await code.fill('#0af')
    await expect(page.locator('.appearance-color-value')).toHaveText('#00AAFF')
    await page.keyboard.press('Escape')
    await expect(popover).toBeHidden()
    await expect(themeColorTrigger(page)).toBeFocused()

    await page.keyboard.press('Enter')
    await expect(popover.locator('input[name="theme-preset"]').first()).toBeFocused()
    await page.keyboard.press('Shift+Tab')
    await expect(themeColorTrigger(page)).toBeFocused()
    await expect(popover).toBeVisible()
    await page.keyboard.press('Shift+Tab')
    await expect(page.locator('input[name="density"]:checked')).toBeFocused()
    expect(await saved(page)).toEqual(before)
})

test('dragging in the area keeps following the pointer past its edge, and a click elsewhere closes the popover', async ({ configureProvider, context, extensionId }) => {
    await configureProvider({ apiKey: 'sk-ok', language: 'en', theme: 'light' })
    const page = await appearance(context, extensionId)
    await chooseThemePreset(page, 'green')
    await themeColorTrigger(page).click()
    await expect(area(page)).toBeVisible()
    const box = (await area(page).boundingBox())!
    await page.mouse.move(box.x + 20, box.y + 20)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width + 30, box.y - 30, { steps: 4 })
    await expect(area(page)).toHaveAttribute('aria-valuetext', 'Saturation 100%, brightness 100%')
    await page.mouse.move(box.x - 30, box.y - 30, { steps: 4 })
    await expect(area(page)).toHaveAttribute('aria-valuetext', 'Saturation 0%, brightness 100%')
    await page.mouse.up()
    await expect(page.locator('.appearance-color-value')).toHaveText('#FFFFFF')
    await expect(themeColorPopover(page)).toBeVisible()
    await page.mouse.click(box.x - 200, box.y)
    await expect(themeColorPopover(page)).toBeHidden()
})

for (const { locale, theme, width, height, fontSize } of [
    { locale: 'en', theme: 'dark', width: 320, height: 640, fontSize: 'large' },
    { locale: 'zh-CN', theme: 'light', width: 1100, height: 760, fontSize: 'default' },
] as const) test(`the popover fits a ${width} by ${height} window with ${fontSize} text and leaves its button visible`, async ({ configureProvider, context, extensionId }, info) => {
    await configureProvider({ apiKey: 'sk-ok', language: locale, theme, fontSize })
    const page = await appearance(context, extensionId), popover = themeColorPopover(page)
    await resizeViewport(page, { width, height })
    await themeColorTrigger(page).scrollIntoViewIfNeeded()
    await themeColorTrigger(page).click()
    await expect(popover).toBeVisible()
    await chooseThemePart(popover, 'tint')
    await popover.locator('.color-code input').fill('#f9a8d4')
    // The new label can widen the button, and the popover then moves with it.
    await expect(themeColorTrigger(page)).toHaveAttribute('data-tint', '#f9a8d4')
    await expect.poll(async () => {
        const box = (await popover.boundingBox())!, button = (await themeColorTrigger(page).boundingBox())!
        return box.x + box.width <= button.x || box.y + box.height <= button.y || button.y + button.height <= box.y
    }).toBe(true)
    const box = (await popover.boundingBox())!
    expect(box.x).toBeGreaterThanOrEqual(8)
    expect(box.y).toBeGreaterThanOrEqual(8)
    expect(box.x + box.width).toBeLessThanOrEqual(width - 8)
    expect(box.y + box.height).toBeLessThanOrEqual(height - 8)
    expect(await popover.evaluate(node => [node.scrollWidth - node.clientWidth, document.documentElement.scrollWidth - innerWidth])).toEqual([0, 0])
    await page.screenshot({ path: info.outputPath(`popover-${width}.png`) })
})

test('forced colors keep the real colors in the picker and mark the chosen preset', async ({ configureProvider, context, extensionId }, info) => {
    await configureProvider({ apiKey: 'sk-ok', language: 'en', theme: 'light' })
    const page = await appearance(context, extensionId), popover = themeColorPopover(page)
    await page.emulateMedia({ forcedColors: 'active', colorScheme: 'dark' })
    await chooseThemePreset(page, 'green')
    await themeColorTrigger(page).click()
    await expect(popover).toBeVisible()
    const chosen = popover.locator('.theme-preset:has(input:checked)')
    expect(await chosen.evaluate(node => getComputedStyle(node).backgroundImage)).toContain('rgb(20, 120, 58)')
    await expect(chosen.locator('svg')).toHaveCSS('opacity', '1')
    expect(await chosen.evaluate(node => getComputedStyle(node, '::before').borderTopColor)).not.toBe('rgba(0, 0, 0, 0)')
    await page.screenshot({ path: info.outputPath('forced-colors.png') })
})
