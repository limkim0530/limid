import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import type { Locator, Page } from '@playwright/test'
import { CONFIGURATION_DESTINATIONS, GENERAL_GROUPS } from '../../src/features/settings/general-groups'
import { expect, test, card } from '../fixtures/extension'
import { recordContentSpeech, recordPageSpeech } from '../fixtures/inline-speech'
import { chooseQuickSource } from '../fixtures/navigation'
import { openGeneralGroup } from '../fixtures/options-navigation'
import { selectQuickOriginal } from '../fixtures/quick-contextual-lookup'
import { dragResultText } from '../fixtures/result-selection'
import { configureWordHover, hoverWord, wordPopup } from '../fixtures/word-hover'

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

// Section 3.2 of STYLE-GUIDE.md: one look for each purpose, wherever the button is.
const CLEAR = 'rgba(0, 0, 0, 0)'
const COLORS = {
    light: { accent: 'rgb(37, 99, 235)', strong: 'rgb(29, 78, 216)', soft: 'rgb(236, 242, 254)', line: 'rgb(191, 212, 252)', danger: 'rgb(163, 42, 53)', muted: 'rgb(82, 95, 117)' },
    dark: { accent: 'rgb(122, 174, 255)', strong: 'rgb(149, 191, 255)', soft: 'rgb(33, 49, 79)', line: 'rgb(77, 111, 166)', danger: 'rgb(255, 159, 165)', muted: 'rgb(165, 176, 194)' },
} as const
// Not buttons to the eye: drop-downs, tabs, navigation, rows of a list, links in a sentence, handles and the speaker inside running text.
const OTHER_CONTROLS = '.page-select-trigger, .task-options-trigger, .workspace-tabs button, .settings-nav-group button, .model-select, .record-disclosure, .link, .inline-speech, .ocr-move, .ocr-corner, .ai-card__picker, .ai-card__target, .ai-card__size'

/** Every visible button that is neither 32px with 13px text, 28px with 12px text nor a 28px icon, times the text size. */
const oddSizes = (root: Page | Locator, scale: number): Promise<string[]> => root.locator('button:visible').evaluateAll((buttons, { scale, others }) => buttons.flatMap(button => {
    if (button.matches(others)) return []
    const style = getComputedStyle(button), box = button.getBoundingClientRect(), text = button.textContent.trim()
    const near = (value: number, wanted: number) => Math.abs(value - wanted * scale) < .6
    const least = Number.parseFloat(style.minHeight), font = Number.parseFloat(style.fontSize)
    const wrapped = box.height > least + font
    const fits = text ? (near(least, 32) && near(font, 13) || near(least, 28) && near(font, 12)) && (wrapped || Math.abs(box.height - least) < .6) : near(box.height, 28) && near(box.width, 28)
    return fits ? [] : [`${button.getAttribute('class') ?? `in ${button.parentElement?.getAttribute('class')}`} "${text || button.getAttribute('aria-label')}": ${box.width}x${box.height}, ${style.fontSize}`]
}), { scale, others: OTHER_CONTROLS })

for (const variant of [
    { name: 'zh-CN light default', language: 'zh-CN', theme: 'light', fontSize: 'default', scale: 1 },
    { name: 'en dark large', language: 'en', theme: 'dark', fontSize: 'large', scale: 1.25 },
] as const) {
    const { language, theme, fontSize, scale } = variant, colors = COLORS[theme]
    /** A button that fades from the expected color to another one passes when it is read too early, so end the fade first. */
    const settle = (button: Locator) => button.evaluate(node => { for (const fade of node.getAnimations({ subtree: true })) fade.finish() })
    const saved = async (button: Locator) => {
        await expect(button).toHaveAttribute('aria-pressed', 'true'); await settle(button)
        await expect(button).toHaveCSS('color', colors.accent); await expect(button).toHaveCSS('background-color', CLEAR)
        await expect(button.locator('path')).toHaveCSS('fill', colors.accent)
    }
    const switchedOn = async (button: Locator) => {
        await expect(button).toHaveAttribute('aria-pressed', 'true'); await settle(button)
        await expect(button).toHaveCSS('color', colors.accent); await expect(button).toHaveCSS('background-color', colors.soft)
    }
    const accentText = async (button: Locator) => {
        await settle(button)
        await expect(button).toHaveCSS('color', colors.strong); await expect(button).toHaveCSS('background-color', CLEAR)
        await expect(button).toHaveCSS('font-size', `${12 * scale}px`); await expect(button).toHaveCSS('border-top-color', CLEAR)
    }
    const plainIcon = async (button: Locator) => {
        await settle(button)
        await expect(button).toHaveCSS('color', colors.muted); await expect(button).toHaveCSS('background-color', CLEAR)
        await expect(button).toHaveCSS('border-top-color', CLEAR); await expect(button).toHaveCSS('border-radius', '6px')
    }
    const danger = async (button: Locator, bordered: boolean) => {
        await settle(button)
        await expect(button).toHaveCSS('color', colors.danger)
        if (bordered) await expect(button).not.toHaveCSS('border-top-color', CLEAR)
        else await expect(button).toHaveCSS('border-top-color', CLEAR)
    }
    const soft = async (button: Locator) => {
        await settle(button)
        await expect(button).toHaveCSS('color', colors.strong); await expect(button).toHaveCSS('background-color', colors.soft); await expect(button).toHaveCSS('border-top-color', colors.line)
    }
    /** Selects the start of a result. The side panel and the card share this bar but not the styles of its buttons. */
    const resultBar = async (page: Page, body: Locator, bar: Locator) => {
        const manual = bar.locator('button.accent')
        await dragResultText({ page, body, manual }, body.locator('.ai-markdown > p, .plain').first(), 0, 8)
        await accentText(manual); await plainIcon(bar.locator('.selection-cancel'))
    }
    const sizes = async (root: Page | Locator) => { expect(await oddSizes(root, scale)).toEqual([]) }

    test(`one look for each purpose in the side panel (${variant.name})`, async ({ configureProvider, context, extensionId, server }) => {
        await recordPageSpeech(context)
        await configureProvider({ apiKey: 'sk-context', language, theme, fontSize })
        const panel = await context.newPage()
        await panel.setViewportSize({ width: 400, height: 760 })
        await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`)
        const tabs = panel.locator('.workspace-tabs button'), input = panel.locator('#workbench-input'), main = panel.locator('main')
        const run = async (text: string) => { await input.fill(text); await input.press('Control+Enter') }
        const away = () => panel.mouse.move(1, 1)

        await tabs.nth(2).click()
        await expect(panel.locator('.empty-inline button.link, .hint button.link')).toHaveCSS('text-decoration-line', 'underline')
        await sizes(panel)

        // The result: saved, reading aloud, stopping and trying again
        await tabs.nth(0).click(); await run('bank')
        await expect(main).toHaveAttribute('data-status', 'completed')
        await panel.locator('.result-actions .save-button').click(); await away()
        await saved(panel.locator('.result-actions .save-button'))
        await panel.locator('.result-actions .speak-button').click(); await away()
        await switchedOn(panel.locator('.result-actions .speak-button'))
        await panel.locator('.result-actions .speak-button').click()
        await sizes(panel)
        const release = server.holdNextStream()
        try {
            await run('The bank lends money beside the river bank.')
            await danger(panel.locator('.result-stop'), false); await sizes(panel)
            await panel.locator('.result-stop').click(); await away()
            await expect(main).toHaveAttribute('data-status', 'cancelled')
            await soft(panel.locator('.result-panel button.soft')); await sizes(panel)
        } finally { release() }
        await panel.locator('.result-panel button.soft').click()
        await expect(main).toHaveAttribute('data-status', 'completed')

        // The selection bar of the result, then the one of the original and the lookup it opens
        await resultBar(panel, panel.locator('.translation-result'), panel.locator('.result-selection')); await sizes(panel)
        await input.focus(); await panel.keyboard.press('Control+Home')
        for (let index = 0; index < 3; index++) await panel.keyboard.press('Shift+ArrowRight')
        await expect(panel.locator('.lookup-submit')).toBeEnabled()
        for (const button of [panel.locator('.lookup-translate'), panel.locator('.lookup-submit')]) await accentText(button)
        await plainIcon(panel.locator('.lookup-candidate-slot .selection-cancel'))
        await sizes(panel)
        await panel.locator('.lookup-submit').click()
        await expect(panel.locator('.lookup-actions')).toBeVisible(); await expect(main).toHaveAttribute('data-status', 'completed')
        await sizes(panel)

        // The records
        for (const [tab, star] of [[1, true], [2, false]] as const) {
            await tabs.nth(tab).click(); await expect(panel.locator('.record-item')).not.toHaveCount(0)
            if (star) { await panel.locator('.history-star').first().click(); await away(); await saved(panel.locator('.history-star').first()) }
            else { await panel.locator('.record-item .speak-button').first().click(); await away(); await switchedOn(panel.locator('.record-item .speak-button').first()); await panel.locator('.record-item .speak-button').first().click() }
            await panel.locator('.record-disclosure').first().click()
            await danger(panel.locator('.record-item button.danger').first(), false)
            await danger(panel.locator('.record-management button.danger'), false)
            await panel.locator('.record-management button.danger').click(); await away()
            const confirm = panel.locator('.record-management button.danger, .history-clear-confirm button.danger')
            await danger(confirm, true); await expect(confirm.locator('svg')).toBeVisible()
            await sizes(panel)
        }
        await panel.locator('.generation-trigger').click(); await expect(panel.locator('.vocabulary-generation')).toHaveAttribute('aria-busy', 'false')
        await sizes(panel)
        await panel.locator('.generation-close').click(); await panel.locator('.review-entry').click(); await expect(panel.locator('.review-word')).toBeVisible()
        await sizes(panel)

        // Recognition
        await tabs.nth(0).click(); await panel.locator('.source-heading button').first().click()
        await panel.locator('dialog.ocr-reader input[type=file]').setInputFiles(ocrSample)
        await accentText(panel.locator('button.ocr-link')); await sizes(panel.locator('dialog.ocr-reader'))
    })

    test(`one look for each purpose in the cards (${variant.name})`, async ({ configureProvider, context, extensionId, openFixturePage, server }) => {
        await configureProvider({ apiKey: 'sk-context', language, theme, fontSize, quickCard: { startPinned: true } })
        const page = await openFixturePage('quick-contextual')
        await page.setViewportSize({ width: 700, height: 760 })
        const speech = await recordContentSpeech(context, page, extensionId)
        const quick = card(page), away = () => page.mouse.move(1, 1), release = server.holdNextStream()
        try {
            await chooseQuickSource(page, '#source')
            const stop = quick.locator('.ai-btn.danger')
            await danger(stop, false); await sizes(quick)
            await stop.click(); await away()
            await expect(quick).toHaveAttribute('data-status', 'cancelled')
            await soft(quick.locator('.ai-btn.soft')); await sizes(quick)
        } finally { release() }
        await quick.locator('.ai-btn.soft').click()
        await expect(quick).toHaveAttribute('data-status', 'completed')
        await away(); await switchedOn(quick.locator('.ai-card__pin'))
        const listen = quick.locator('.ai-card__primary-actions .speak-button')
        await listen.click(); await away(); await switchedOn(listen); await listen.click(); await speech.dispose()
        await resultBar(page, quick.locator('.ai-card__result'), quick.locator('.result-selection')); await sizes(quick)
        await selectQuickOriginal(page, 4, 8)
        await expect(quick.locator('.lookup-submit')).toBeEnabled()
        for (const button of [quick.locator('.lookup-translate'), quick.locator('.lookup-submit')]) await accentText(button)
        await plainIcon(quick.locator('.lookup-candidate-slot .selection-cancel'))
        await sizes(quick)
        await quick.locator('.lookup-submit').click()
        await expect(quick.locator('.ai-card__lookup-identity')).toBeVisible(); await expect(quick).toHaveAttribute('data-status', 'completed')
        const save = quick.locator('.ai-card__primary-actions .save-button')
        await expect(save).toBeEnabled()
        if (await save.getAttribute('aria-pressed') === 'false') await save.click()
        await away(); await saved(save); await sizes(quick)
    })

    test(`one look for each purpose in the word card and the settings (${variant.name})`, async ({ configureProvider, context, extensionId }) => {
        await recordPageSpeech(context)
        await configureProvider({ apiKey: 'sk-hover', language, theme, fontSize })
        const options = await configureWordHover(context, extensionId), panel = await context.newPage()
        await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`)
        await panel.locator('#workbench-input').fill('Original parent passage with careful readers.')
        await panel.locator('#workbench-input').press('Control+Enter')
        await expect(panel.locator('main')).toHaveAttribute('data-status', 'completed')
        await hoverWord(panel, panel.locator('.translation-result'))
        const popup = wordPopup(panel), title = popup.locator('h3')
        await expect(popup).toContainText('attentive and thoughtful')
        await popup.locator('.save-button').click(); await popup.locator('.speak-button').click(); await title.hover()
        await saved(popup.locator('.save-button')); await switchedOn(popup.locator('.speak-button')); await accentText(popup.locator('button.accent:visible'))
        await sizes(popup); await panel.close()

        await options.reload(); await options.setViewportSize({ width: 1000, height: 760 })
        for (const destination of [...CONFIGURATION_DESTINATIONS, ...GENERAL_GROUPS]) {
            await openGeneralGroup(options, destination)
            const page = options.locator(`[data-settings-panel="${destination}"]`)
            for (const button of await page.locator('button.quiet.danger:visible').all()) await danger(button, false)
            for (const button of await page.locator('button.accent:visible').all()) await accentText(button)
            await sizes(page)
        }
        await openGeneralGroup(options, 'reset')
        await options.locator('[data-settings-panel=reset] button.quiet.danger').first().click(); await options.mouse.move(1, 1)
        await danger(options.locator('[data-settings-panel=reset] button.danger:not(.quiet)'), true)
        await sizes(options)
    })
}

test('with forced colors a button that is on uses the system highlight everywhere', async ({ configureProvider, context, extensionId, openFixturePage }) => {
    await configureProvider({ apiKey: 'sk-context', language: 'en', theme: 'light', quickCard: { startPinned: true } })
    const highlighted = async (button: Locator) => {
        await expect(button).toHaveAttribute('aria-pressed', 'true')
        const system = await button.evaluate(node => { const probe = node.cloneNode() as HTMLElement; probe.removeAttribute('class'); probe.style.cssText = 'all: initial; forced-color-adjust: none; color: HighlightText; background: Highlight'; node.after(probe); const { color, backgroundColor } = getComputedStyle(probe); probe.remove(); return { color, backgroundColor } })
        await expect(button).toHaveCSS('background-color', system.backgroundColor); await expect(button).toHaveCSS('color', system.color)
    }
    const page = await openFixturePage('quick-contextual')
    await page.emulateMedia({ forcedColors: 'active' })
    await chooseQuickSource(page, '#source')
    await expect(card(page)).toHaveAttribute('data-status', 'completed')
    await highlighted(card(page).locator('.ai-card__pin'))
    await page.screenshot({ path: resolve(screenshotDir, 'forced-card.png') })
    const panel = await context.newPage()
    await panel.emulateMedia({ forcedColors: 'active' })
    await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`)
    await panel.locator('#workbench-input').fill('bank'); await panel.locator('#workbench-input').press('Control+Enter')
    await expect(panel.locator('main')).toHaveAttribute('data-status', 'completed')
    await panel.locator('.result-actions .save-button').click()
    await highlighted(panel.locator('.result-actions .save-button'))
    await panel.screenshot({ path: resolve(screenshotDir, 'forced-panel.png') })
    await panel.locator('.workspace-tabs button').nth(1).click()
    await panel.locator('.history-star').first().click()
    await highlighted(panel.locator('.history-star').first())
    await panel.screenshot({ path: resolve(screenshotDir, 'forced-history.png') })
})
