import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test, card } from '../fixtures/extension'
import { chooseQuickSource } from '../fixtures/navigation'
import { openGeneralGroup } from '../fixtures/options-navigation'

const ocrSample = resolve(import.meta.dirname, '../fixtures/ocr.png')
const screenshotDir = resolve(import.meta.dirname, '../../.output/e2e/button-consistency')
mkdirSync(screenshotDir, { recursive: true })

for (const variant of [
    { name: 'zh-CN light default', locale: 'zh-CN', theme: 'light', fontSize: 'default', width: 1100, panelWidth: 420 },
    { name: 'en dark large', locale: 'en', theme: 'dark', fontSize: 'large', width: 360, panelWidth: 360 },
] as const) {
    test(`Options shortcut copy, danger hover and button consistency (${variant.name})`, async ({ configureProvider, context, extensionId }) => {
        await configureProvider({ apiKey: 'sk-ok', language: variant.locale, theme: variant.theme, fontSize: variant.fontSize })
        const page = await context.newPage()
        await page.setViewportSize({ width: variant.width, height: 760 })
        await page.goto(`chrome-extension://${extensionId}/options.html`)

        // 1. Cross-platform shortcut keycaps
        await openGeneralGroup(page, 'shortcuts')
        const shortcutRows = page.locator('.shortcuts-section .setting-row')
        await expect(shortcutRows).toHaveCount(3)
        expect(await shortcutRows.evaluateAll(rows => rows.map(row => [...row.querySelectorAll('kbd')].map(node => node.textContent)))).toEqual([
            ['Alt/Option', 'Shift', 'S'],
            ['Alt/Option', 'Shift', 'T'],
            ['Alt/Option', 'Shift', 'O'],
        ])

        // 2. Danger quiet button retains danger color and gains a subtle red hover background
        await openGeneralGroup(page, 'providers')
        const deleteProvider = page.locator('.project-actions button.quiet.danger')
        await expect(deleteProvider).toBeVisible()
        const dangerResting = await deleteProvider.evaluate(node => {
            const style = getComputedStyle(node)
            return { color: style.color, background: style.backgroundColor, radius: style.borderRadius, weight: style.fontWeight }
        })
        expect(dangerResting.radius).toBe('8px')
        expect(dangerResting.weight).toBe('500')
        expect(dangerResting.background).toBe('rgba(0, 0, 0, 0)')
        await deleteProvider.hover()
        await expect.poll(() => deleteProvider.evaluate(node => getComputedStyle(node).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)')
        expect(await deleteProvider.evaluate(node => getComputedStyle(node).color)).toBe(dangerResting.color)

        // 3. Secondary outlined button matches unified 8px / 500 and hover fill
        const testButton = page.locator('.connection-test button:not(.page-select-trigger)').first()
        const secResting = await testButton.evaluate(node => {
            const style = getComputedStyle(node)
            return { background: style.backgroundColor, radius: style.borderRadius, weight: style.fontWeight }
        })
        expect(secResting.radius).toBe('8px')
        expect(secResting.weight).toBe('500')
        await testButton.hover()
        await expect.poll(() => testButton.evaluate(node => getComputedStyle(node).backgroundColor)).not.toBe(secResting.background)

        // 4. The chosen value of a drop-down reads as text, not as a button
        expect(await page.locator('.page-select-trigger:visible').evaluateAll(nodes => [...new Set(nodes.map(node => getComputedStyle(node).fontWeight))])).toEqual(['400'])

        await openGeneralGroup(page, 'shortcuts')
        await page.locator('.shortcuts-section').scrollIntoViewIfNeeded()
        await page.screenshot({ path: resolve(screenshotDir, `options-${variant.locale}-${variant.theme}-${variant.fontSize}.png`) })
    })

    test(`Side Panel, OCR & Quick Card unified buttons and hover states (${variant.name})`, async ({ configureProvider, openFixturePage, context, extensionId }) => {
        await configureProvider({ apiKey: 'sk-ok', language: variant.locale, theme: variant.theme, fontSize: variant.fontSize, quickCard: { startPinned: true } })
        const panel = await context.newPage()
        await panel.setViewportSize({ width: variant.panelWidth, height: 760 })
        await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`)
        await expect(panel.locator('.run-bar > button.primary')).toBeVisible()

        // Side Panel spacing & primary hover parity
        expect(await panel.locator('.workbench-navigation').evaluate(node => getComputedStyle(node).gap)).toBe('2px')
        expect(await panel.locator('.source-heading .row').evaluate(node => getComputedStyle(node).gap)).toBe('2px')
        expect(await panel.locator('.result-actions').evaluate(node => getComputedStyle(node).gap)).toBe('4px')

        const input = panel.locator('#workbench-input')
        await input.fill('Design tokens ensure visual consistency.')
        const primary = panel.locator('.run-bar > button.primary')
        await expect(primary).toBeEnabled()
        await primary.hover()
        await expect(primary).toHaveCSS('background-color', variant.theme === 'light' ? 'rgb(29, 78, 216)' : 'rgb(149, 191, 255)')

        // Selection bar button now has visible hover background
        await panel.bringToFront()
        await input.scrollIntoViewIfNeeded()
        await input.focus()
        await panel.keyboard.press('Control+Home')
        for (let index = 0; index < 6; index++) await panel.keyboard.press('Shift+ArrowRight')
        const lookupBtn = panel.locator('.selection-bar button.lookup-submit')
        await expect(lookupBtn).toBeVisible()
        await expect(lookupBtn).toBeEnabled()
        const selRestBg = await lookupBtn.evaluate(node => getComputedStyle(node).backgroundColor)
        expect(selRestBg).toBe('rgba(0, 0, 0, 0)')
        await lookupBtn.hover()
        await expect.poll(() => lookupBtn.evaluate(node => getComputedStyle(node).backgroundColor)).not.toBe(selRestBg)

        await panel.screenshot({ path: resolve(screenshotDir, `sidepanel-${variant.locale}-${variant.theme}-${variant.fontSize}.png`) })

        // OCR Dialog shortcut copy & ocr-link hover
        await panel.locator('.source-heading button').first().click()
        const dialog = panel.locator('dialog.ocr-reader')
        await expect(dialog).toBeVisible()
        await expect(dialog.locator('.ocr-shortcut kbd')).toHaveText('Ctrl/Cmd + V')
        await dialog.locator('input[type=file]').setInputFiles(ocrSample)
        const ocrLink = dialog.locator('button.ocr-link')
        await expect(ocrLink).toBeVisible()
        const ocrLinkRestBg = await ocrLink.evaluate(node => getComputedStyle(node).backgroundColor)
        await ocrLink.hover()
        await expect.poll(() => ocrLink.evaluate(node => getComputedStyle(node).backgroundColor)).not.toBe(ocrLinkRestBg)
        await panel.screenshot({ path: resolve(screenshotDir, `ocr-${variant.locale}-${variant.theme}-${variant.fontSize}.png`) })
        await dialog.locator('.ocr-header button').click()

        // Quick Card spacing, link picker hover & unified .ai-btn style
        const page = await openFixturePage('quick-contextual')
        await page.setViewportSize({ width: variant.width === 1100 ? 1024 : 360, height: 800 })
        await chooseQuickSource(page, '#source')
        const quick = card(page)
        await expect(quick).toHaveAttribute('data-status', 'completed')
        expect(await quick.locator('.ai-card__header-actions').evaluate(node => getComputedStyle(node).gap)).toBe('2px')
        expect(await quick.locator('.ai-card__original-tools').evaluate(node => getComputedStyle(node).gap)).toBe('2px')
        expect(await quick.locator('.ai-card__primary-actions').evaluate(node => getComputedStyle(node).gap)).toBe('2px')
        const picker = quick.locator('.ai-card__picker')
        const pickerRestBg = await picker.evaluate(node => getComputedStyle(node).backgroundColor)
        await picker.hover()
        await expect.poll(() => picker.evaluate(node => getComputedStyle(node).backgroundColor)).not.toBe(pickerRestBg)
        const quickCopy = quick.locator('.ai-card__actions button.ai-btn').first()
        const quickBtnStyle = await quickCopy.evaluate(node => ({ radius: getComputedStyle(node).borderRadius, weight: getComputedStyle(node).fontWeight }))
        expect(quickBtnStyle.radius).toBe('6px')
        expect(quickBtnStyle.weight).toBe('500')
        await page.screenshot({ path: resolve(screenshotDir, `quick-${variant.locale}-${variant.theme}-${variant.fontSize}.png`) })
    })
}
