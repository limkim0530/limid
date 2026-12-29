import { chooseBackupFile, choosePageSelect } from '../fixtures/page-controls'
import { chooseSettingsRadio, chooseGeneralGroup, openGeneralGroup  } from '../fixtures/options-navigation'
import { chooseThemePreset, setAccentColor, themeColorDot, themeColorPopover, themeColorTrigger } from '../fixtures/theme-color'
import type { BrowserContext, Locator, Page, TestInfo, Worker } from '@playwright/test'
import type { AppearancePreferences, Locale, Settings, WorkbenchSession } from '@limid/contracts'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { commonMessages } from '../../src/i18n/messages/common'
import { optionsMessages } from '../../src/i18n/messages/options'
import { quickMessages } from '../../src/i18n/messages/quick'
import { sidepanelMessages } from '../../src/i18n/messages/sidepanel'
import { nativePublicRows } from '../fixtures/backup-snapshot'
import { card, expect, resizeViewport, selectControlText, selectElementText, test, trigger } from '../fixtures/extension'
import { CONTEXTUAL_SOURCE, MARKDOWN_TEXT, type FixtureServer } from '../fixtures/fixture-server'

const DEFAULTS: AppearancePreferences = { fontSize: 'default', density: 'comfortable', accentColor: null }
const LARGE: AppearancePreferences = { fontSize: 'large', density: 'compact', accentColor: '#aa00ff' }
const variants = [
    { locale: 'en', theme: 'light', width: 1024, color: null },
    { locale: 'en', theme: 'dark', width: 320, color: '#ffffff' },
    { locale: 'zh-CN', theme: 'light', width: 320, color: '#ffff00' },
    { locale: 'zh-CN', theme: 'dark', width: 1024, color: '#aa00ff' },
] as const
const host = (page: Page) => page.locator('limid-quick-ui')
const triggerHost = (page: Page) => page.locator('limid-trigger')

async function general(context: BrowserContext, id: string, locale: Locale = 'en') {
    const page = await context.newPage()
    await page.goto(`chrome-extension://${id}/options.html`)
    await expect(page.locator('html')).toHaveAttribute('lang', locale)
    await openGeneralGroup(page, 'appearance')
    await expect(page.getByRole('combobox', { name: optionsMessages[locale]['appearance.fontSize'], exact: true })).toBeVisible()
    return page
}
async function workspace(context: BrowserContext, id: string, locale: Locale = 'en') {
    const page = await context.newPage()
    await page.goto(`chrome-extension://${id}/sidepanel.html`)
    await expect(page.locator('#workbench-input')).toBeVisible()
    await expect(page.locator('html')).toHaveAttribute('lang', locale)
    return page
}
async function color(page: Page, value: string) {
    await setAccentColor(page, value)
    await expect(page.locator('.appearance-color-value')).toHaveText(value.toUpperCase())
    await expect(page.locator('html')).toHaveAttribute('data-accent', 'custom')
}
async function edit(page: Page, value: AppearancePreferences, locale: Locale = 'en') {
    await chooseGeneralGroup(page, 'appearance')
    await choosePageSelect(page.getByRole('combobox', { name: optionsMessages[locale]['appearance.fontSize'], exact: true }), value.fontSize)
    await chooseSettingsRadio(page, optionsMessages[locale]['appearance.density'], value.density)
    if (value.accentColor !== null) await color(page, value.accentColor)
    else if (await themeColorTrigger(page).getAttribute('data-accent') !== 'default') await chooseThemePreset(page, 'default')
}
async function save(page: Page, locale: Locale = 'en') {
    const target = page.getByRole('button', { name: optionsMessages[locale]['save.button'], exact: true })
    await target.click()
    await expect(target).toBeDisabled()
}
async function visual(target: Locator, value: AppearancePreferences) {
    await expect(target).toHaveAttribute('data-font-size', value.fontSize)
    await expect(target).toHaveAttribute('data-density', value.density)
    if (value.accentColor === null) await expect(target).not.toHaveAttribute('data-accent')
    else await expect(target).toHaveAttribute('data-accent', 'custom')
}
async function complete(panel: Page, server: FixtureServer, text: string, locale: Locale = 'en') {
    const count = server.requests.length + 1
    await panel.locator('#workbench-input').fill(text)
    await panel.getByRole('button', { name: sidepanelMessages[locale]['run.translate'], exact: true }).click()
    await expect(panel.locator('main')).toHaveAttribute('data-status', 'completed')
    await expect.poll(() => server.requests.length).toBe(count)
    await expect.poll(() => server.requests.at(-1)?.completed).toBe(true)
}
async function openCard(page: Page) {
    await selectElementText(page, '#para')
    await trigger(page).click()
    await expect(card(page)).toHaveAttribute('data-status', 'completed')
}
async function metrics(target: Locator) {
    return target.evaluate((node) => {
        const css = getComputedStyle(node), rect = node.getBoundingClientRect()
        return { font: Number.parseFloat(css.fontSize), padding: Number.parseFloat(css.paddingTop), gap: Number.parseFloat(css.gap), color: css.color, background: css.backgroundColor, outline: css.outlineColor, outlineWidth: css.outlineWidth, filter: css.filter, forcedColorAdjust: css.forcedColorAdjust, width: rect.width, height: rect.height }
    })
}
async function focus(target: Locator, page: Page) {
    await page.bringToFront()
    await target.scrollIntoViewIfNeeded()
    await target.focus()
    if (await target.evaluate((node) => node.classList.contains('ai-trigger'))) await page.keyboard.press('Home')
    else { await page.keyboard.press('Shift+Tab'); await page.keyboard.press('Tab') }
    await expect(target).toBeFocused()
    await expect.poll(() => target.evaluate((node) => node.matches(':focus-visible'))).toBe(true)
}
async function targets(root: Locator, iconSize?: number) {
    const values = await root.locator('button, select, input:not([type="checkbox"]):not([type="radio"]), label.checkbox, label.radio').evaluateAll((nodes) => nodes.map((node) => {
        const box = node.getBoundingClientRect()
        return { name: node.getAttribute('aria-label') ?? node.textContent, width: box.width, height: box.height, grip: node.classList.contains('ai-card__size'), icon: node.classList.contains('ai-btn--icon') }
    }).filter((box) => box.width > 0 && box.height > 0))
    for (const box of values) {
        if (box.grip) { expect([box.width, box.height]).toEqual([14, 14]); continue }
        expect(box.height, box.name).toBeGreaterThanOrEqual(box.icon && iconSize ? iconSize : 28)
        if (box.icon && iconSize) expect(box.width, box.name).toBeGreaterThanOrEqual(iconSize)
    }
    return values
}
function ratio(a: string, b: string) {
    const luminance = (value: string) => {
        const channels = value.match(/[\d.]+/g)!.slice(0, 3).map(Number).map((n) => n / 255)
        return channels.map((n) => n <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4).reduce((total, n, index) => total + n * [.2126, .7152, .0722][index]!, 0)
    }
    const first = luminance(a), second = luminance(b)
    return (Math.max(first, second) + .05) / (Math.min(first, second) + .05)
}
function archive(info: TestInfo, evidence: unknown, directory = resolve('.output/e2e/appearance-preferences')) {
    mkdirSync(directory, { recursive: true })
    writeFileSync(resolve(directory, info.title.replace(/[^a-z0-9-]/gi, '-').replace(/-+/g, '-') + '.json'), JSON.stringify({ dateUtc: new Date().toISOString(), source: 'Actual Chromium, E2E build, normal controls and Worker; media emulation is separate from user OS acceptance.', title: info.title, evidence }, null, 2) + '\n')
}
async function noOverflow(page: Page) {
    const box = await page.evaluate(() => ({ width: innerWidth, scroll: document.documentElement.scrollWidth }))
    expect(box.scroll).toBeLessThanOrEqual(box.width)
}

for (const variant of variants) {
    test(`125% fonts and independent spacing across documents, trigger, card and review ${variant.locale} ${variant.theme} ${variant.width}`, async ({ configureProvider, context, extensionId, openFixturePage, server }, info) => {
        await configureProvider({ apiKey: 'sk-word', theme: variant.theme, language: variant.locale })
        const options = await general(context, extensionId, variant.locale), panel = await workspace(context, extensionId, variant.locale), page = await openFixturePage('word')
        for (const surface of [options, panel, page]) await resizeViewport(surface, { width: variant.width, height: 800 })
        await complete(panel, server, 'serendipity', variant.locale)
        const saveWord = panel.locator('.result-actions').getByRole('button', { name: variant.locale === 'zh-CN' ? '收藏' : 'Save word', exact: true })
        await saveWord.hover()
        await expect(saveWord).toHaveAttribute('title', variant.locale === 'zh-CN' ? '收藏到生词本' : commonMessages.en['action.saveWordTitle'])
        await saveWord.click()
        await expect(panel.locator('.result-actions button[aria-pressed="true"]')).toHaveText(commonMessages[variant.locale]['action.saved'])
        await page.bringToFront()
        await selectElementText(page, '#word')
        await expect(trigger(page)).toBeVisible()
        const oldPanel = await metrics(panel.locator('.translation-result'))
        const oldOptions = await metrics(options.locator('h1'))
        const compact: AppearancePreferences = { fontSize: 'large', density: 'compact', accentColor: variant.color }
        await edit(options, compact, variant.locale)
        expect((await metrics(options.locator('h1'))).font).toBeCloseTo(oldOptions.font * 1.25)
        await expect(panel.locator('.translation-result')).toHaveCSS('font-size', `${oldPanel.font}px`)
        await expect(trigger(page)).toHaveCSS('width', '28px')
        await save(options, variant.locale)
        await visual(panel.locator('html'), compact)
        await visual(triggerHost(page), compact)
        await expect(panel.locator('.translation-result')).toHaveCSS('font-size', '17.5px')
        await expect(panel.locator('.original-text')).not.toBeVisible()
        await expect(panel.locator('#workbench-input')).toHaveCSS('font-size', '17.5px')
        await expect(themeColorTrigger(options)).toBeVisible()
        await expect(options.getByRole('combobox', { name: optionsMessages[variant.locale]['appearance.fontSize'], exact: true })).toHaveCSS('font-size', '16.25px')
        await expect(options.getByText(optionsMessages[variant.locale]['appearance.themeColor.hint'], { exact: true })).toHaveCSS('font-size', '15px')
        await expect(trigger(page)).toHaveCSS('width', '32px')
        await expect(trigger(page).locator('svg')).toHaveCSS('width', '20px')
        await trigger(page).click()
        await expect(card(page)).toHaveAttribute('data-status', 'completed')
        await expect(card(page).locator('.ai-card__result')).toHaveCSS('font-size', '17.5px')
        await expect(card(page).locator('.ai-card__reading')).toHaveCSS('padding-top', '3px')
        await expect(card(page).locator('.ai-card__controls')).toHaveCSS('padding-top', '9px')
        await expect(card(page).locator('.ai-card__reading')).toHaveCSS('overflow-y', 'auto')
        await panel.getByRole('button', { name: sidepanelMessages[variant.locale]['nav.history'], exact: true }).click()
        await expect(panel.locator('.history-result').first()).toHaveCSS('font-size', '15px')
        await expect(panel.locator('.history-text').first()).toHaveCSS('font-size', '16.25px')
        await expect(panel.locator('.history-item .record-row').first()).toHaveCSS('padding-top', '7.5px')
        await panel.getByRole('button', { name: sidepanelMessages[variant.locale]['nav.vocabulary'], exact: true }).click()
        await expect(panel.locator('.vocabulary-term')).toHaveCSS('font-size', '16.25px')
        await panel.getByRole('button', { name: sidepanelMessages[variant.locale]['review.start'], exact: true }).click()
        await expect(panel.locator('.review-term')).toHaveCSS('font-size', '30px')
        await expect(panel.locator('.review-card')).toHaveCSS('padding-top', '0px'); await expect(panel.locator('.vocabulary-review')).toHaveCSS('gap', '6px')
        const before = { options: await metrics(options.getByRole('group', { name: optionsMessages[variant.locale]['appearance.title'], exact: true })), card: await metrics(card(page)), review: await metrics(panel.locator('.review-card')) }
        await chooseSettingsRadio(options, optionsMessages[variant.locale]['appearance.density'], 'comfortable')
        await save(options, variant.locale)
        await expect(card(page).locator('.ai-card__reading')).toHaveCSS('padding-top', '4px')
        await expect(panel.locator('.review-card')).toHaveCSS('padding-top', '0px'); await expect(panel.locator('.vocabulary-review')).toHaveCSS('gap', '8px')
        await expect(panel.locator('.review-term')).toHaveCSS('font-size', '30px')
        expect((await metrics(options.getByRole('group', { name: optionsMessages[variant.locale]['appearance.title'], exact: true }))).height).toBeGreaterThan(before.options.height)
        const clickTargets = await targets(options.locator('main')), quickTargets = await targets(card(page), 30)
        await noOverflow(options)
        await noOverflow(panel)
        expect(server.requests).toHaveLength(2)
        archive(info, { variant, previewPanelFontUnchanged: oldPanel.font, before, clickTargets, quickTargets, providerRequests: server.requests.length })
    })
}

for (const layout of ['standard', 'compact'] as const) {
    test(`existing ${layout} card and Panel retain Copy, raw text and placement through A to B to null and page root 8/32`, async ({ configureProvider, context, extensionId, openFixturePage, server }, info) => {
        await configureProvider({ apiKey: 'sk-markdown', quickCard: { layout, startPinned: true } })
        const options = await general(context, extensionId), panel = await workspace(context, extensionId), page = await openFixturePage()
        await complete(panel, server, 'Panel original.')
        await page.evaluate(() => { document.documentElement.style.fontSize = '8px' })
        await openCard(page)
        await edit(options, LARGE)
        await save(options)
        await visual(host(page), LARGE)
        await expect(host(page)).toHaveAttribute('data-layout', layout)
        await expect(card(page).locator('.ai-card__reading')).toHaveCSS('padding-top', layout === 'compact' ? '4px' : '3px')
        await expect(card(page).locator('.ai-card__result')).toHaveCSS('max-height', 'none')
        await expect(card(page).locator('.ai-card__reading')).toHaveCSS('overflow-y', 'auto')
        await expect(card(page).locator('.ai-card__result')).toHaveCSS('font-size', '17.5px')
        await page.evaluate(() => { document.documentElement.style.fontSize = '32px' })
        await expect(card(page).locator('.ai-card__result')).toHaveCSS('font-size', '17.5px')
        if (layout === 'compact') await card(page).getByRole('button', { name: quickMessages.en['card.expand'], exact: true }).click()
        const copy = card(page).getByRole('button', { name: commonMessages.en['action.copy'], exact: true })
        await copy.click()
        await expect(card(page).getByRole('button', { name: commonMessages.en['action.copied'], exact: true })).toBeVisible()
        await page.locator('#ta').fill('')
        await page.locator('#ta').focus()
        await page.keyboard.press('Control+V')
        await expect(page.locator('#ta')).toHaveValue(MARKDOWN_TEXT)
        await panel.locator('.result-actions').getByRole('button', { name: commonMessages.en['action.copy'], exact: true }).click()
        await expect(panel.locator('.result-actions button').first()).toHaveText(commonMessages.en['action.copied'])
        const before = server.requests.length
        await edit(options, { ...LARGE, accentColor: '#ffffff' })
        await save(options)
        await edit(options, DEFAULTS)
        await save(options)
        await visual(host(page), DEFAULTS)
        await visual(panel.locator('html'), DEFAULTS)
        await expect(card(page).getByRole('button', { name: commonMessages.en['action.copied'], exact: true })).toBeVisible()
        await expect(panel.locator('.result-actions button').first()).toHaveText(commonMessages.en['action.copied'])
        await expect(host(page)).toHaveAttribute('data-layout', 'standard')
        await expect(card(page).locator('.ai-card__result')).toHaveCSS('font-size', '14px')
        await expect(card(page).locator('.ai-card__pin .ui-icon')).toHaveCSS('width', '16px')
        const colors = await host(page).evaluate((node) => Array.from((node as HTMLElement).style).filter((name) => name.startsWith('--ui-accent-')))
        expect(colors).toEqual([])
        expect(server.requests).toHaveLength(before)
        archive(info, { layout, expanded: layout === 'compact', rootFontSizes: [8, 32], rawClipboardPaste: await page.locator('#ta').inputValue(), providerRequests: before, customVariablesAfterNull: colors })
    })
}

for (const theme of ['light', 'dark'] as const) {
    test(`custom black white yellow and saturated accents have readable actual text, fills, hover and focus on ${theme} surfaces`, async ({ configureProvider, context, extensionId, openFixturePage, server }, info) => {
        await configureProvider({ apiKey: 'sk-ok', theme })
        const options = await general(context, extensionId), panel = await workspace(context, extensionId), page = await openFixturePage(), selected = await openFixturePage()
        await panel.locator('#workbench-input').fill('An enabled primary target.')
        await selectElementText(selected, '#para')
        await selectControlText(page, '#ta', 0, 9)
        await trigger(page).click()
        await expect(card(page)).toHaveAttribute('data-status', 'completed')
        const records = []
        for (const raw of ['#000000', '#ffffff', '#ffff00', '#aa00ff']) {
            await color(options, raw)
            expect((await themeColorDot(options)).accent).toBe(rgb(raw))
            const primary = options.locator('.save-area .primary')
            const optionBase = await metrics(primary)
            await primary.hover()
            const optionHover = await metrics(primary)
            expect(ratio(optionBase.color, optionBase.background)).toBeGreaterThanOrEqual(4.5)
            expect(ratio(optionHover.color, optionHover.background)).toBeGreaterThanOrEqual(4.5)
            expect(optionHover.filter).toBe('none')
            await save(options)
            await visual(host(page), { ...DEFAULTS, accentColor: raw })
            await visual(triggerHost(selected), { ...DEFAULTS, accentColor: raw })
            // The Quick card has no filled accent button; its write action is an icon button that only shows the accent focus ring.
            const panelPrimary = panel.locator('.run-bar .primary'), quickWrite = card(page).locator('.ai-card__write')
            const panelBase = await metrics(panelPrimary), triggerBase = await metrics(trigger(selected))
            expect(ratio(panelBase.color, panelBase.background)).toBeGreaterThanOrEqual(4.5)
            expect(ratio(triggerBase.color, triggerBase.background)).toBeGreaterThanOrEqual(4.5)
            await panelPrimary.hover()
            const panelHover = await metrics(panelPrimary)
            expect(ratio(panelHover.color, panelHover.background)).toBeGreaterThanOrEqual(4.5)
            await focus(quickWrite, page)
            const quickFocus = await metrics(quickWrite), cardBase = await metrics(card(page))
            expect(ratio(quickFocus.outline, cardBase.background)).toBeGreaterThanOrEqual(3)
            await focus(trigger(selected), selected)
            const triggerFocus = await metrics(trigger(selected))
            expect(ratio(triggerFocus.outline, triggerFocus.background)).toBeGreaterThanOrEqual(3)
            records.push({ raw, optionBase, optionHover, panelBase, panelHover, quickFocus, triggerBase, triggerFocus })
        }
        expect(server.requests).toHaveLength(1)
        archive(info, { theme, records, providerRequests: server.requests.length })
    })
}

test('CSS selects both custom theme groups on system changes, and explicit light overrides dark without writes', async ({ configureProvider, context, extensionId, openFixturePage, server }, info) => {
    await configureProvider({ apiKey: 'sk-ok' })
    const options = await general(context, extensionId), panel = await workspace(context, extensionId), page = await openFixturePage(), selected = await openFixturePage()
    await color(options, '#000000')
    await save(options)
    await openCard(page)
    await selectElementText(selected, '#para')
    const before = await options.evaluate(async () => (await chrome.storage.local.get('settings')).settings as Settings)
    const groups = []
    for (const colorScheme of ['light', 'dark', 'light'] as const) {
        for (const surface of [options, panel, page, selected]) await surface.emulateMedia({ colorScheme })
        expect((await themeColorDot(options)).accent).toBe('rgb(0, 0, 0)')
        const expected = colorScheme === 'light' ? 'rgb(0, 0, 0)' : 'rgb(173, 173, 173)'
        await expect(options.locator('.settings-nav-wide [aria-current="page"]')).toHaveCSS('color', expected)
        await expect(panel.locator('.run-bar .primary')).toHaveCSS('background-color', expected)
        await expect(trigger(selected)).toHaveCSS('color', expected)
        await card(page).getByRole('button', { name: quickMessages.en['card.pin'], exact: true }).click()
        await page.mouse.move(1, 1) // Under the pointer the button has the stronger accent.
        await expect(card(page).locator('.ai-card__pin')).toHaveCSS('color', expected)
        await card(page).getByRole('button', { name: quickMessages.en['card.unpin'], exact: true }).click()
        groups.push({ colorScheme, accent: expected })
    }
    expect(await options.evaluate(async () => (await chrome.storage.local.get('settings')).settings as Settings)).toEqual(before)
    await options.getByRole('radio', { name: optionsMessages.en['appearance.light'], exact: true }).check()
    await save(options)
    for (const surface of [options, panel, page, selected]) await surface.emulateMedia({ colorScheme: 'dark' })
    await expect(trigger(selected)).toHaveCSS('color', 'rgb(0, 0, 0)')
    await expect(options.locator('.settings-nav-wide [aria-current="page"]')).toHaveCSS('color', 'rgb(0, 0, 0)')
    expect(server.requests).toHaveLength(1)
    archive(info, { groups, storageUnchangedAcrossMedia: true, explicitLightOverridesDark: true })
})

test('forced colors, higher contrast, reduced motion and keyboard focus use actual system roles', async ({ configureProvider, context, extensionId, openFixturePage }, info) => {
    await configureProvider({ apiKey: 'sk-ok', theme: 'dark' })
    const options = await general(context, extensionId), page = await openFixturePage(), selected = await openFixturePage()
    await edit(options, { ...LARGE, accentColor: '#ffffff' })
    await save(options)
    await openCard(page)
    await selectElementText(selected, '#para')
    const cdp = await context.newCDPSession(page)
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-contrast', value: 'more' }] })
    await expect(card(page)).toHaveCSS('border-top-width', '2px')
    await cdp.detach()
    for (const surface of [options, page, selected]) await surface.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce', colorScheme: 'dark' })
    await expect(card(page)).toHaveCSS('transition-duration', '0s')
    await expect(trigger(selected)).toHaveCSS('transition-duration', '0s')
    await focus(card(page).getByRole('button', { name: commonMessages.en['action.close'], exact: true }).first(), page)
    const quick = await metrics(card(page).getByRole('button', { name: commonMessages.en['action.close'], exact: true }).first())
    await focus(trigger(selected), selected)
    const selectedMetrics = await metrics(trigger(selected))
    expect(quick.forcedColorAdjust).toBe('auto')
    expect(selectedMetrics.forcedColorAdjust).toBe('auto')
    expect(quick.outlineWidth).toBe('2px')
    expect(selectedMetrics.outlineWidth).toBe('2px')
    const body = await metrics(options.locator('body'))
    expect(ratio(body.color, body.background)).toBeGreaterThanOrEqual(4.5)
    archive(info, { quick, trigger: selectedMetrics, document: body, media: 'forced-colors active / prefers-contrast more / reduced-motion reduce; no user OS result' })
})

async function cardPosition(options: Page): Promise<unknown> {
    return options.evaluate(async () => (await chrome.storage.local.get('quickCardPosition')).quickCardPosition)
}
async function insideViewport(page: Page) {
    const box = await card(page).boundingBox(), viewport = page.viewportSize()!
    expect(box).not.toBeNull()
    expect(box!.x).toBeGreaterThanOrEqual(7)
    expect(box!.y).toBeGreaterThanOrEqual(7)
    expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width - 7)
    expect(box!.y + box!.height).toBeLessThanOrEqual(viewport.height - 7)
    const close = await card(page).getByRole('button', { name: commonMessages.en['action.close'], exact: true }).first().boundingBox()
    expect(close!.y + close!.height).toBeLessThanOrEqual(viewport.height - 7)
    return box!
}

for (const mode of ['selection', 'anchor', 'held'] as const) {
    test(`visual resize keeps ${mode} positioning, reachable title and scroll without a position write`, async ({ configureProvider, context, extensionId, openFixturePage, server }, info) => {
        await configureProvider({ apiKey: 'sk-markdown', quickCard: { startPinned: true, placement: mode === 'selection' ? 'selection' : 'remembered' } })
        const options = await general(context, extensionId), page = await openFixturePage()
        await resizeViewport(page, { width: 1024, height: 800 })
        await openCard(page)
        const title = card(page).locator('.ai-card__handle')
        if (mode !== 'selection') {
            await title.focus()
            for (let move = 0; move < 12; move += 1) { await page.keyboard.press('Shift+ArrowRight'); await page.keyboard.press('Shift+ArrowDown') }
            await expect.poll(() => cardPosition(options)).toBeDefined()
            if (mode === 'anchor') {
                await card(page).getByRole('button', { name: commonMessages.en['action.close'], exact: true }).first().click()
                await page.mouse.click(5, 5)
                await expect(card(page)).toHaveCount(0)
                await openCard(page)
            }
        }
        const stored = await cardPosition(options), before = await insideViewport(page), count = server.requests.length
        await edit(options, LARGE)
        await save(options)
        await visual(host(page), LARGE)
        await expect.poll(async () => { const box = await card(page).boundingBox(); return Boolean(box && box.y + box.height <= 793) }).toBe(true)
        const after = await insideViewport(page)
        if (mode === 'anchor') { expect(Math.abs(after.x - (1016 - after.width))).toBeLessThanOrEqual(1); expect(Math.abs(after.y - (792 - after.height))).toBeLessThanOrEqual(1) }
        if (mode === 'held') { expect(after.x).toBe(before.x); expect(Math.abs(after.y - Math.min(before.y, 792 - after.height))).toBeLessThanOrEqual(1) }
        expect(await cardPosition(options)).toEqual(stored)
        await resizeViewport(page, { width: 320, height: 320 })
        const short = await insideViewport(page)
        const scroll = await card(page).locator('.ai-card__reading').evaluate((node) => ({ client: node.clientHeight, scroll: node.scrollHeight, overflow: getComputedStyle(node).overflowY }))
        expect(scroll.scroll).toBeGreaterThan(scroll.client)
        expect(scroll.overflow).toBe('auto')
        await focus(card(page).getByRole('button', { name: commonMessages.en['action.close'], exact: true }).first(), page)
        expect(await cardPosition(options)).toEqual(stored)
        expect(server.requests).toHaveLength(count)
        archive(info, { mode, stored, before, after, short, scroll, providerRequests: count, stylePositionWrites: 0 })
    })
}

for (const surface of ['Panel', 'standard', 'compact'] as const) {
    test(`saving visual preferences during a live ${surface} stream preserves the fragment and explicit Stop`, async ({ configureProvider, context, extensionId, openFixturePage, server }, info) => {
        await configureProvider({ apiKey: 'sk-ok', quickCard: { layout: surface === 'compact' ? 'compact' : 'standard', startPinned: true } })
        const options = await general(context, extensionId)
        server.holdNextStream()
        let page: Page, result: Locator, state: Locator
        if (surface === 'Panel') {
            page = await workspace(context, extensionId)
            await page.locator('#workbench-input').fill('A live original.')
            await page.getByRole('button', { name: sidepanelMessages.en['run.translate'], exact: true }).click()
            state = page.locator('main'); result = page.locator('.translation-result')
        } else {
            page = await openFixturePage()
            await selectElementText(page, '#para')
            await trigger(page).click()
            state = card(page); result = card(page).locator('.ai-card__text')
        }
        await expect(state).toHaveAttribute('data-status', 'streaming')
        await expect(result).toContainText('敏捷')
        const prefix = await result.innerText()
        await edit(options, LARGE)
        await save(options)
        await visual(surface === 'Panel' ? page.locator('html') : host(page), LARGE)
        expect(await result.innerText()).toContain(prefix)
        expect(server.requests).toHaveLength(1)
        await expect(state).toHaveAttribute('data-status', 'streaming')
        if (surface === 'compact') {
            await expect(host(page)).toHaveAttribute('data-layout', 'compact')
            await card(page).getByRole('button', { name: quickMessages.en['card.expand'], exact: true }).click()
        }
        await state.getByRole('button', { name: commonMessages.en['action.stop'], exact: true }).click()
        await expect(state).toHaveAttribute('data-status', 'cancelled')
        await expect.poll(() => server.requests[0]?.aborted).toBe(true)
        expect(await result.innerText()).toContain(prefix)
        expect(server.requests).toHaveLength(1)
        archive(info, { surface, prefix, stoppedText: await result.innerText(), providerRequests: 1, aborted: server.requests[0]!.aborted })
    })
}

interface CurrentBackup { format: string; formatVersion: number; exportedAt: string; appVersion: string; includesApiKeys: boolean; settings: Settings; history: unknown[]; vocabulary: unknown[] }
const data = (page: Page) => page.getByRole('region', { name: 'Backup & sync', exact: true })
async function exportSaved(options: Page): Promise<CurrentBackup> {
    await chooseGeneralGroup(options, 'data')
    const [download] = await Promise.all([options.waitForEvent('download'), data(options).getByRole('button', { name: 'Export backup', exact: true }).click()])
    return JSON.parse(readFileSync(await download.path(), 'utf8')) as CurrentBackup
}
async function settings(options: Page): Promise<Settings> { return options.evaluate(async () => (await chrome.storage.local.get('settings')).settings as Settings) }
async function importJson(options: Page, json: unknown) {
    await chooseGeneralGroup(options, 'data')
    await chooseBackupFile(data(options).locator('input[type="file"]'), { name: 'current-settings.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(json)) })
    const summary = data(options).locator('[data-backup-summary]')
    await summary.getByRole('button', { name: 'Import', exact: true }).click()
    await summary.getByRole('button', { name: 'Import now', exact: true }).click()
    await expect(data(options).locator('[data-backup-results]')).toBeVisible()
}

test('current JSON exports saved appearance despite a draft and imports the whole group with local revision and Key ownership', async ({ configureProvider, context, extensionId }, info) => {
    await configureProvider({ apiKey: 'sk-ok' })
    const options = await general(context, extensionId)
    await edit(options, LARGE)
    await save(options)
    const saved = await settings(options)
    const exporter = await general(context, extensionId)
    await edit(options, { ...DEFAULTS, accentColor: '#ffff00' })
    await chooseGeneralGroup(options, 'data')
    await expect(data(options).getByRole('button', { name: 'Export backup', exact: true })).toBeDisabled()
    const downloaded = await exportSaved(exporter)
    expect(downloaded.settings.appearance).toEqual(saved.appearance)
    expect(downloaded.settings.providers.every((provider) => provider.apiKey === '')).toBe(true)
    expect(downloaded.includesApiKeys).toBe(false)
    await save(options)
    const before = await settings(options)
    await importJson(options, downloaded)
    const imported = await settings(options)
    const expected = { ...downloaded.settings, revision: before.revision + 1, providers: downloaded.settings.providers.map((provider) => ({ ...provider, apiKey: before.providers.find((local) => local.id === provider.id)!.apiKey })) }
    expect(imported).toEqual(expected)
    await visual(options.locator('html'), LARGE)
    await options.reload()
    await visual(options.locator('html'), LARGE)
    await openGeneralGroup(options, 'appearance')
    await edit(options, { ...DEFAULTS, accentColor: '#000000' })
    await save(options)
    const librariesOnly = { ...downloaded, settings: undefined, includesApiKeys: false }
    const beforeLibraries = await settings(options)
    await importJson(options, librariesOnly)
    expect(await settings(options)).toEqual(beforeLibraries)
    archive(info, { saved, downloaded, before, imported, sourceUnchangedWhileExport: true, librariesOnlyChangedAppearance: false })
})

for (const field of ['missing-color', 'fontSize', 'density', 'newline-color'] as const) {
    test(`current JSON rejects ${field} before summary or any write`, async ({ configureProvider, context, extensionId }, info) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const options = await general(context, extensionId)
        const before = await settings(options), file = await exportSaved(options)
        if (field === 'missing-color') Reflect.deleteProperty(file.settings.appearance, 'accentColor')
        else if (field === 'newline-color') file.settings.appearance.accentColor = '#abcdef\n'
        else Object.assign(file.settings.appearance, { [field]: 'unsupported' })
        await chooseBackupFile(data(options).locator('input[type="file"]'), { name: 'invalid-settings.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(file)) })
        await expect(data(options).getByRole('alert')).toBeVisible()
        await expect(data(options).locator('[data-backup-summary]')).toHaveCount(0)
        expect(await settings(options)).toEqual(before)
        archive(info, { field, rejectedBeforeSummary: true, storageUnchanged: true })
    })
}

test('two real Options pages protect a dirty appearance preview and Discard loads the saved values', async ({ configureProvider, context, extensionId }, info) => {
    await configureProvider({ apiKey: 'sk-ok' })
    const first = await general(context, extensionId), second = await general(context, extensionId)
    await edit(first, { ...LARGE, accentColor: '#ffffff' })
    await edit(second, { ...DEFAULTS, density: 'compact', accentColor: '#000000' })
    await save(second)
    await expect(first.getByRole('button', { name: 'Discard edits & load latest', exact: true })).toBeVisible()
    await visual(first.locator('html'), { ...LARGE, accentColor: '#ffffff' })
    await expect(first.locator('.appearance-color-value')).toHaveText('#FFFFFF')
    await first.getByRole('button', { name: 'Discard edits & load latest', exact: true }).click()
    await visual(first.locator('html'), { ...DEFAULTS, density: 'compact', accentColor: '#000000' })
    await expect(first.locator('.appearance-color-value')).toHaveText('#000000')
    archive(info, { dirtyPreviewPreserved: true, discardedToSavedValues: true, saved: await settings(first) })
})

test('Markdown code and MathML inherit exactly one 125% step while syntax colors and requests stay unchanged', async ({ configureProvider, context, extensionId, openFixturePage, server }, info) => {
    await configureProvider({ apiKey: 'sk-rich' })
    const options = await general(context, extensionId), panel = await workspace(context, extensionId), page = await openFixturePage()
    await complete(panel, server, 'Math and code original.')
    await openCard(page)
    const records = []
    for (const surface of [panel.locator('.translation-result'), card(page).locator('.ai-card__result')]) {
        await expect(surface.locator('math').first()).toBeVisible()
        await expect(surface.locator('.hljs-keyword').first()).toBeVisible()
        records.push({ code: await metrics(surface.locator('pre code').first()), math: await metrics(surface.locator('math').first()), keyword: await metrics(surface.locator('.hljs-keyword').first()) })
    }
    await edit(options, LARGE)
    await save(options)
    await visual(host(page), LARGE)
    const changed = []
    for (const [index, surface] of [panel.locator('.translation-result'), card(page).locator('.ai-card__result')].entries()) {
        const values = { code: await metrics(surface.locator('pre code').first()), math: await metrics(surface.locator('math').first()), keyword: await metrics(surface.locator('.hljs-keyword').first()) }
        expect(values.code.font).toBeCloseTo(records[index]!.code.font * 1.25)
        expect(values.math.font).toBeCloseTo(records[index]!.math.font * 1.25)
        expect(values.keyword.color).toBe(records[index]!.keyword.color)
        changed.push(values)
    }
    expect(server.requests).toHaveLength(2)
    archive(info, { before: records, after: changed, providerRequests: 2 })
})

test('large compact control cards keep every action and title reachable in a 320 by 320 viewport', async ({ configureProvider, context, extensionId, openFixturePage, server }, info) => {
    await configureProvider({ apiKey: 'sk-ok', quickCard: { layout: 'compact', startPinned: true } })
    const options = await general(context, extensionId), page = await openFixturePage('editing')
    await resizeViewport(page, { width: 320, height: 320 })
    const original = await page.locator('#ta').inputValue()
    await selectControlText(page, '#ta', 7, 18)
    await trigger(page).click()
    await expect(card(page)).toHaveAttribute('data-status', 'completed')
    await edit(options, LARGE)
    await save(options)
    await visual(host(page), LARGE)
    await expect(host(page)).toHaveAttribute('data-layout', 'standard')
    const buttons = await card(page).locator('button').all()
    const records = []
    for (const button of buttons) {
        if (!await button.isVisible() || !await button.isEnabled()) continue
        await focus(button, page)
        const box = await button.boundingBox(), frame = await insideViewport(page)
        expect(box!.y).toBeGreaterThanOrEqual(frame.y)
        expect(box!.y + box!.height).toBeLessThanOrEqual(frame.y + frame.height)
        records.push({ name: await button.getAttribute('aria-label') ?? await button.innerText(), box, frame })
    }
    expect(await page.locator('#ta').inputValue()).toBe(original)
    expect(server.requests).toHaveLength(1)
    archive(info, { records, layout: 'standard despite compact preference', originalInputUnchanged: true, providerRequests: 1 })
})

const OPTION_ACCENTS = {
    light: { accent: '#2563eb', hover: '#1d4ed8', onAccent: '#ffffff', soft: '#ecf2fe', line: '#dce1ea', background: '#edf1f8', surface: '#ffffff', topbar: 'rgba(255, 255, 255, 0.68)' },
    dark: { accent: '#7aaeff', hover: '#95bfff', onAccent: '#0c1930', soft: '#21314f', line: '#2e3545', background: '#10131a', surface: '#161a24', topbar: 'rgba(20, 25, 37, 0.7)' },
} as const
const accentEvidence = resolve('.output/e2e/appearance-preferences')
function rgb(hex: string) { return `rgb(${[1, 3, 5].map(offset => Number.parseInt(hex.slice(offset, offset + 2), 16)).join(', ')})` }

async function defaultOptionAccent(page: Page, theme: 'light' | 'dark') {
    const palette = OPTION_ACCENTS[theme], primary = page.locator('.save-area button.primary')
    await page.mouse.move(0, 0)
    await expect(primary).toHaveCSS('background-color', rgb(palette.accent))
    await expect(primary).toHaveCSS('color', rgb(palette.onAccent))
    const selected = page.locator('.settings-nav-wide [aria-current="page"]')
    await expect(selected).toHaveCSS('color', rgb(palette.accent))
    await expect(selected).toHaveCSS('background-color', rgb(palette.soft))
    const radio = page.locator('.ui-segment:has(input[name="theme"]:checked) > span')
    await expect(radio).toHaveCSS('color', rgb(palette.accent))
    await expect(radio).toHaveCSS('background-color', rgb(palette.surface))
    await expect(page.getByRole('radiogroup', { name: 'Theme', exact: true })).toHaveCSS('border-color', rgb(palette.line))
    await expect(page.locator('input[name="theme"]:checked')).toHaveCSS('accent-color', rgb(palette.accent))
    await expect(page.locator('body')).toHaveCSS('background-color', rgb(palette.background))
    await expect(page.locator('.app-header')).toHaveCSS('background-color', palette.topbar)
    const swatch = await themeColorDot(page)
    expect(swatch).toEqual({ accent: rgb(palette.accent), tint: rgb('#93c5fd') })
    await expect(page.locator('html')).not.toHaveAttribute('data-tint')
    await expect(themeColorTrigger(page)).toHaveAttribute('data-accent', 'default')
    await expect(page.locator('.appearance-color-value')).toHaveText(optionsMessages.en['appearance.themeColor.preset.default'])
    await expect(themeColorTrigger(page)).toHaveAccessibleDescription(optionsMessages.en['appearance.themeColor.hint'])
    return { theme, swatch, primary: await metrics(primary), navigation: await metrics(selected) }
}

for (const theme of ['light', 'dark'] as const) {
    test(`default Options explicit ${theme} overrides the opposite OS with readable controls and a matching color dot`, async ({ configureProvider, context, extensionId, server }, info) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const page = await general(context, extensionId)
        await page.setViewportSize({ width: 1100, height: 880 })
        await page.emulateMedia({ colorScheme: theme === 'light' ? 'dark' : 'light' })
        const before = await settings(page), primary = page.locator('.save-area button.primary')
        await page.locator(`input[name="theme"][value="${theme}"]`).check()
        await expect(primary).toBeEnabled()
        const base = await defaultOptionAccent(page, theme)
        for (const value of [base.primary, base.navigation]) expect(ratio(value.color, value.background)).toBeGreaterThanOrEqual(4.5)
        await primary.hover()
        await expect(primary).toHaveCSS('background-color', rgb(OPTION_ACCENTS[theme].hover))
        await expect(primary).toHaveCSS('filter', 'none')
        const hover = await metrics(primary)
        expect(ratio(hover.color, hover.background)).toBeGreaterThanOrEqual(4.5)
        await focus(primary, page)
        const focused = await metrics(primary), header = await metrics(page.locator('.app-header'))
        expect(focused.outline).toBe(rgb(OPTION_ACCENTS[theme].accent))
        expect(ratio(focused.outline, header.background)).toBeGreaterThanOrEqual(3)
        expect(await settings(page)).toEqual(before)
        await save(page)
        expect(await settings(page)).toEqual({ ...before, revision: before.revision + 1, appearance: { ...before.appearance, theme } })
        expect(server.requests).toHaveLength(0)
        archive(info, { base, hover, focused, source: null, providerRequests: 0 }, accentEvidence)
    })

    test(`custom source colors save and reload before reset returns to the ${theme} default without changing other fields`, async ({ configureProvider, context, extensionId, server }, info) => {
        await configureProvider({ apiKey: 'sk-ok', theme })
        const page = await general(context, extensionId), before = await settings(page)
        await page.emulateMedia({ colorScheme: theme === 'light' ? 'dark' : 'light' })
        const sources = []
        for (const raw of ['#FFB000', '#00baff']) {
            await color(page, raw)
            const swatch = await themeColorDot(page)
            expect(swatch.accent).toBe(rgb(raw))
            const primary = await metrics(page.locator('.save-area button.primary'))
            expect(ratio(primary.color, primary.background)).toBeGreaterThanOrEqual(4.5)
            await save(page)
            await page.reload()
            await chooseGeneralGroup(page, 'appearance')
            await expect(themeColorTrigger(page)).toHaveAttribute('data-accent', raw.toLowerCase())
            expect((await themeColorDot(page)).accent).toBe(rgb(raw))
            expect((await settings(page)).appearance).toEqual({ ...before.appearance, accentColor: raw.toLowerCase() })
            sources.push({ raw, swatch, primary })
        }
        const panel = await workspace(context, extensionId)
        await expect(panel.locator('html')).toHaveAttribute('data-accent', 'custom')
        const panelColor = await metrics(panel.locator('.run-bar button.primary'))
        await chooseThemePreset(page, 'default')
        const reset = await defaultOptionAccent(page, theme)
        expect(await page.locator('html').evaluate(node => Array.from((node as HTMLElement).style).filter(name => /^--ui-(?:accent|tint)-/.test(name)))).toEqual([])
        expect((await settings(page)).appearance.accentColor).toBe('#00baff')
        expect(await metrics(panel.locator('.run-bar button.primary'))).toEqual(panelColor)
        await save(page)
        await expect(panel.locator('html')).not.toHaveAttribute('data-accent')
        await expect(panel.locator('.run-bar button.primary')).toHaveCSS('background-color', rgb(OPTION_ACCENTS[theme].accent))
        expect(await settings(page)).toEqual({ ...before, revision: before.revision + 3 })
        expect(server.requests).toHaveLength(0)
        archive(info, { sources, reset, source: null, savedRevision: before.revision + 3, providerRequests: 0 }, accentEvidence)
    })
}

test('system default follows light dark light media, and opening the color popover edits and writes nothing', async ({ configureProvider, context, extensionId, server }, info) => {
    await configureProvider({ apiKey: 'sk-ok' })
    const page = await general(context, extensionId), before = await settings(page), records = []
    for (const colorScheme of ['light', 'dark', 'light'] as const) {
        await page.emulateMedia({ colorScheme })
        records.push(await defaultOptionAccent(page, colorScheme))
        await expect(page.locator('html')).not.toHaveAttribute('data-theme')
        await expect(page.locator('.save-area button.primary')).toBeDisabled()
        expect(await settings(page)).toEqual(before)
    }
    await themeColorTrigger(page).click()
    await expect(themeColorPopover(page)).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(themeColorPopover(page)).toBeHidden()
    await expect(themeColorTrigger(page)).toBeFocused()
    await expect(themeColorTrigger(page)).toHaveAttribute('data-accent', 'default')
    await expect(page.locator('.save-area button.primary')).toBeDisabled()
    await chooseGeneralGroup(page, 'translation')
    await chooseGeneralGroup(page, 'appearance')
    await defaultOptionAccent(page, 'light')
    expect(await settings(page)).toEqual(before)
    expect(server.requests).toHaveLength(0)
    archive(info, { records, popoverOpenedThenEscape: true, settingsAndRevisionUnchanged: true, source: null, providerRequests: 0 }, accentEvidence)
})

for (const variant of [{ scheme: 'light', locale: 'en' }, { scheme: 'dark', locale: 'zh-CN' }] as const) {
    test(`system role Save avoids the forced-color text backplate on ${variant.scheme} with default and custom source colors`, async ({ configureProvider, context, extensionId, server }, info) => {
        const { scheme, locale } = variant
        await configureProvider({ apiKey: 'sk-ok', theme: 'dark', language: locale })
        const page = await general(context, extensionId, locale), before = await settings(page)
        await page.setViewportSize({ width: 480, height: 880 })
        await page.emulateMedia({ forcedColors: 'active', colorScheme: scheme, reducedMotion: 'reduce' })
        const primary = page.locator('.save-area button.primary')
        await expect(primary).toBeDisabled()
        await choosePageSelect(page.getByLabel(optionsMessages[locale]['appearance.fontSize'], { exact: true }), 'large')
        await expect(primary).toBeEnabled()
        await expect(primary).toHaveCSS('forced-color-adjust', 'none')
        await expect(primary).toHaveCSS('filter', 'none')
        const base = await metrics(primary)
        expect((await themeColorDot(page)).accent).toBe(base.background)
        expect(base.color).not.toBe(base.background)
        await primary.hover()
        expect(await metrics(primary)).toEqual(base)
        await focus(primary, page)
        const focused = await metrics(primary)
        expect(focused.outline).toBe(base.background)
        await page.screenshot({ path: info.outputPath('options-default-forced.png') })
        await color(page, '#ffffff')
        expect((await themeColorDot(page)).accent).toBe('rgb(255, 255, 255)')
        await expect(themeColorTrigger(page)).toHaveAttribute('data-accent', '#ffffff')
        await primary.hover()
        await expect(primary).toHaveCSS('background-color', base.background)
        await expect(primary).toHaveCSS('color', base.color)
        await expect(primary).toHaveCSS('forced-color-adjust', 'none')
        await expect(primary).toHaveCSS('filter', 'none')
        await page.screenshot({ path: info.outputPath('options-custom-forced.png') })
        expect(await settings(page)).toEqual(before)
        await chooseThemePreset(page, 'default')
        await page.emulateMedia({ forcedColors: 'none', colorScheme: 'light' })
        await page.mouse.move(0, 0)
        await expect(primary).toHaveCSS('background-color', rgb(OPTION_ACCENTS.dark.accent))
        expect((await themeColorDot(page)).accent).toBe(rgb(OPTION_ACCENTS.dark.accent))
        await save(page, locale)
        expect(await settings(page)).toEqual({ ...before, revision: before.revision + 1, appearance: { ...before.appearance, fontSize: 'large' } })
        expect(server.requests).toHaveLength(0)
        archive(info, { scheme, locale, base, focused, customSource: '#ffffff', resetSource: null, providerRequests: 0, glyphVerification: 'Actual PNG review; emulated media is separate from real OS acceptance' }, accentEvidence)
    })
}

/** Resolve this browser's named system roles independently of the product tokens. */
async function systemColors(page: Page) {
    return page.evaluate(() => {
        const reference = document.createElement('span')
        reference.hidden = true
        reference.style.forcedColorAdjust = 'none'
        document.body.append(reference)
        try {
            const colors = ['Highlight', 'HighlightText', 'Canvas', 'GrayText'].map(role => {
                reference.style.color = role
                return getComputedStyle(reference).color
            })
            return { highlight: colors[0]!, highlightText: colors[1]!, canvas: colors[2]!, grayText: colors[3]! }
        } finally { reference.remove() }
    })
}
async function workbenchDraft(page: Page) {
    return page.evaluate(async () => {
        const window = await chrome.windows.getCurrent()
        const key = `workbench.window.${window.id}`
        return ((await chrome.storage.session.get(key))[key] as WorkbenchSession | undefined)?.draft
    })
}
async function settledWorkbench(page: Page, text: string, actionId = 'translate') {
    await expect.poll(async () => {
        const draft = await workbenchDraft(page)
        return draft?.text === text && (draft.actionId ?? 'translate') === actionId
    }).toBe(true)
}
async function workbenchData(page: Page, worker: Worker) {
    // The Worker opens its stores lazily. A display check must not create an empty database itself.
    const database = await worker.evaluate(async () => (await indexedDB.databases()).find(database => database.name === 'limid'))
    const [storage, libraries] = await Promise.all([
        page.evaluate(async () => ({ local: await chrome.storage.local.get(null), session: await chrome.storage.session.get(null), permissions: await chrome.permissions.getAll() })),
        database ? nativePublicRows(worker) : Promise.resolve({ history: [], vocabulary: [] }),
    ])
    return { database, ...storage, ...libraries }
}

for (const variant of [
    { scheme: 'light', locale: 'en', width: 375, appearance: DEFAULTS },
    { scheme: 'dark', locale: 'zh-CN', width: 320, appearance: { fontSize: 'large', density: 'compact', accentColor: '#ffffff' } },
] as const) {
    test(`Workbench system roles preserve real actions, Stop and native disabled on ${variant.scheme}`, async ({ configureProvider, context, extensionId, serviceWorker, server }, info) => {
        const { scheme, locale, width, appearance } = variant
        // Exercise the original unconfigured qualification with valid text before adding a Provider.
        const panel = await workspace(context, extensionId)
        await panel.setViewportSize({ width, height: 880 })
        await panel.emulateMedia({ forcedColors: 'active', colorScheme: scheme })
        const primary = panel.locator('.run-bar > button.primary'), source = panel.locator('#workbench-input')
        await source.fill('A valid source without a configured Provider.')
        await expect(primary).toBeDisabled()
        const unconfiguredRoles = await systemColors(panel)
        await expect(primary).toHaveCSS('background-color', unconfiguredRoles.canvas)
        const noProvider = await metrics(primary)
        await primary.evaluate(button => (button as HTMLButtonElement).click())
        await panel.locator('.task-options-trigger').focus(); await panel.keyboard.press('Tab')
        await expect(primary).not.toBeFocused()
        expect(server.requests).toHaveLength(0)

        await configureProvider({ apiKey: 'sk-ok', language: locale, theme: scheme })
        await expect(panel.locator('html')).toHaveAttribute('lang', locale)
        const options = await general(context, extensionId, locale)
        await edit(options, appearance, locale)
        if (await options.locator('.save-area button.primary').isEnabled()) await save(options, locale)
        await visual(panel.locator('html'), appearance)
        await source.fill(CONTEXTUAL_SOURCE)
        await settledWorkbench(panel, CONTEXTUAL_SOURCE)
        await expect(primary).toHaveAccessibleName(sidepanelMessages[locale]['run.translate'])
        await expect(primary).toBeEnabled()
        // This assertion fails on both old production styles; a correct color pair alone misses the backplate.
        await expect(primary).toHaveCSS('forced-color-adjust', 'none')
        const roles = await systemColors(panel)
        expect(noProvider.forcedColorAdjust).toBe('none')
        expect(noProvider.color).toBe(roles.grayText)
        expect(noProvider.background).toBe(roles.canvas)
        const assertEnabled = async () => {
            await expect(primary).toHaveCSS('color', roles.highlightText)
            await expect(primary).toHaveCSS('background-color', roles.highlight)
            await expect(primary).toHaveCSS('border-color', roles.highlight)
            await expect(primary).toHaveCSS('filter', 'none')
            await expect(primary).toHaveCSS('opacity', '1')
        }
        const before = await workbenchData(panel, serviceWorker)
        await assertEnabled(); await primary.hover(); await assertEnabled()
        await focus(primary, panel)
        const enabled = await metrics(primary)
        expect(enabled.outline).toBe(roles.highlight)
        expect(enabled.outlineWidth).toBe('2px')
        expect(ratio(enabled.color, enabled.background)).toBeGreaterThanOrEqual(4.5)
        expect(ratio(enabled.outline, roles.canvas)).toBeGreaterThanOrEqual(3)
        await primary.hover(); await assertEnabled()
        await panel.screenshot({ path: info.outputPath('workbench-translate-forced.png') })
        // Forced media wins over either explicit theme; leaving it restores the original geometry and colors.
        await panel.emulateMedia({ forcedColors: 'none', colorScheme: scheme === 'light' ? 'dark' : 'light' })
        await panel.mouse.move(0, 0)
        await expect.poll(() => primary.evaluate(node => node.getAnimations().length)).toBe(0)
        const ordinary = await metrics(primary)
        expect(ordinary.forcedColorAdjust).toBe('auto')
        expect(ordinary.background).not.toBe(roles.highlight)
        expect(ordinary.width).toBe(enabled.width); expect(ordinary.height).toBe(enabled.height)
        await panel.emulateMedia({ forcedColors: 'active', colorScheme: scheme }); await assertEnabled()
        expect(await workbenchData(panel, serviceWorker)).toEqual(before)
        expect(server.requests).toHaveLength(0)

        await focus(primary, panel); await primary.press('Enter')
        await expect(panel.locator('main')).toHaveAttribute('data-status', 'completed')
        expect(server.requests).toHaveLength(1)
        const task = panel.locator('.task-options-trigger')
        await task.focus(); await panel.keyboard.press('Enter')
        const action = panel.getByRole('combobox', { name: sidepanelMessages[locale]['field.action'], exact: true })
        await choosePageSelect(action, 'polish'); await action.focus(); await panel.keyboard.press('Escape')
        await expect(task).toBeFocused()
        await expect(primary).toHaveAccessibleName(sidepanelMessages[locale]['run.runAction'])
        await settledWorkbench(panel, CONTEXTUAL_SOURCE, 'polish')
        await focus(primary, panel); await primary.hover(); await assertEnabled()
        await panel.screenshot({ path: info.outputPath('workbench-action-forced.png') })
        const release = server.holdNextStream()
        let partial: string
        try {
            await primary.click()
            await expect(panel.locator('main')).toHaveAttribute('data-status', 'streaming')
            const stop = panel.locator('.result-stop')
            await expect(stop).toHaveAccessibleName(commonMessages[locale]['action.stop'])
            await expect(stop).toBeEnabled()
            await expect(panel.locator('.translation-result')).not.toBeEmpty()
            partial = await panel.locator('.translation-result').innerText()
            await panel.screenshot({ path: info.outputPath('workbench-stop-forced.png') })
            await stop.press('Enter')
            await expect(panel.locator('main')).toHaveAttribute('data-status', 'cancelled')
            await expect(panel.locator('.translation-result')).toHaveText(partial)
            await expect.poll(() => server.requests.at(-1)?.aborted).toBe(true)
            expect(server.requests).toHaveLength(2)
        } finally { release() }
        await expect(panel.locator('main')).toHaveAttribute('data-status', 'cancelled')
        await expect(primary).toHaveAccessibleName(sidepanelMessages[locale]['run.runAction'])

        // Select a real occurrence with the original keyboard path, then use its existing explicit lookup.
        await source.focus(); await panel.keyboard.press('Control+Home')
        for (let index = 0; index < 4; index++) await panel.keyboard.press('ArrowRight')
        for (let index = 4; index < 8; index++) await panel.keyboard.press('Shift+ArrowRight')
        await expect(panel.locator('.lookup-submit')).toBeEnabled()
        await panel.locator('.lookup-submit').click()
        await expect(panel.locator('main')).toHaveAttribute('data-status', 'completed')
        await expect(primary).toHaveAccessibleName(sidepanelMessages[locale]['lookup.action'])
        await expect(primary).toBeEnabled(); await focus(primary, panel); await primary.hover(); await assertEnabled()
        await expect(panel.locator('.lookup-current')).toContainText('bank')
        await panel.screenshot({ path: info.outputPath('workbench-context-forced.png') })
        expect(server.requests).toHaveLength(3)
        const body = JSON.stringify(server.requests.at(-1)?.body)
        expect(body).toContain('selectedWord'); expect(body).toContain('bank')

        await source.fill('   '); await settledWorkbench(panel, '   ')
        await expect(primary).toBeDisabled()
        const disabledBefore = await workbenchData(panel, serviceWorker)
        await expect(primary).toHaveCSS('color', roles.grayText)
        await expect(primary).toHaveCSS('background-color', roles.canvas)
        await expect(primary).toHaveCSS('border-color', roles.grayText)
        await expect(primary).toHaveCSS('forced-color-adjust', 'none')
        await expect(primary).toHaveCSS('opacity', '1')
        await primary.evaluate(button => (button as HTMLButtonElement).click())
        await task.focus(); await panel.keyboard.press('Tab'); await expect(primary).not.toBeFocused()
        const disabled = await metrics(primary)
        await panel.screenshot({ path: info.outputPath('workbench-disabled-forced.png') })
        await panel.emulateMedia({ forcedColors: 'none', colorScheme: scheme }); await panel.mouse.move(0, 0)
        await expect(primary).toHaveCSS('opacity', '0.55')
        await expect(primary).toHaveCSS('forced-color-adjust', 'auto')
        expect(await workbenchData(panel, serviceWorker)).toEqual(disabledBefore)
        expect(server.requests).toHaveLength(3)
        await noOverflow(panel)
        archive(info, { variant, roles, noProvider, enabled, ordinary, partial, disabled, displayOnlyUnchangedFullSettingsLibrariesSessionPermissions: true, explicitProviderRequests: 3, stoppedRequest: 1, glyphVerification: 'Actual PNG review; media emulation is separate from user OS acceptance' }, resolve('.output/e2e/appearance-preferences'))
    })
}

for (const variant of [
    { locale: 'en', theme: 'dark', fontSize: 'large', zoom: 1.125 },
    { locale: 'zh-CN', theme: 'light', fontSize: 'default', zoom: 1 },
] as const) test(`Options title and save controls remain reachable in ${variant.locale}`, async ({ configureProvider, context, extensionId }, info) => {
    const { locale, theme, fontSize, zoom } = variant
    await configureProvider({ apiKey: 'sk-ok', language: locale, theme, fontSize })
    const page = await general(context, extensionId, locale)
    await page.evaluate(scale => { document.documentElement.style.zoom = String(scale) }, zoom)
    const saveButton = page.locator('.save-area > .primary')
    const check = async (state: 'saved' | 'unsaved') => {
        await expect(page.locator('.save-state')).toHaveAttribute('data-state', state)
        await expect(page.locator('.save-state')).toHaveText(optionsMessages[locale][`save.${state}`])
        const errors = await page.locator('.app-header').evaluate(header => {
            const items = Array.from(header.querySelectorAll<HTMLElement>('.app-name > *, .save-state, .primary'))
            const bounds = header.getBoundingClientRect()
            return items.filter((item, index) => {
                const box = item.getBoundingClientRect()
                return box.left < 0 || box.right > innerWidth || box.bottom > bounds.bottom || box.top < 0 ||
                    item.scrollWidth > item.clientWidth + 1 || item.scrollHeight > item.clientHeight + 1 ||
                    items.slice(index + 1).some(other => {
                        const rect = other.getBoundingClientRect()
                        return box.left < rect.right && box.right > rect.left && box.top < rect.bottom && box.bottom > rect.top
                    })
            }).map(item => item.textContent)
        })
        expect(errors).toEqual([])
        await expect(saveButton).toBeInViewport({ ratio: 1 })
    }
    for (const width of [320, 420, 421, 1024]) {
        await resizeViewport(page, { width, height: 550 })
        await page.locator('.settings-shell').evaluate((node, width) => { node.style.width = `calc(100% - ${width === 320 ? 0 : 0.375}px)` }, width)
        await check('saved')
        await chooseSettingsRadio(page, optionsMessages[locale]['appearance.density'], width === 320 || width === 421 ? 'compact' : 'comfortable')
        await check('unsaved')
        if (width === 320) await page.screenshot({ path: info.outputPath(`${locale}-unsaved.png`) })
        if (width === 420 || width === 1024) await saveButton.click()
        else { await saveButton.focus(); await expect(saveButton).toBeFocused(); await page.keyboard.press('Enter') }
        await check('saved')
        if (width === 320) await page.screenshot({ path: info.outputPath(`${locale}-saved.png`) })
    }
})
