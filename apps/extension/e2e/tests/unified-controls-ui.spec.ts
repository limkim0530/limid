import type { Settings } from '@limid/contracts'
import type { Locator, Page, TestInfo } from '@playwright/test'
import { test, expect, card, openTaskOptions, openResultOptions } from '../fixtures/extension'
import { choosePageSelect } from '../fixtures/page-controls'
import { chooseSettingsDestination } from '../fixtures/options-navigation'
import { expectAccessible } from '../fixtures/accessibility'
import { pageSpeech, recordPageSpeech } from '../fixtures/inline-speech'
import { chooseQuickSource } from '../fixtures/navigation'
import { quickOriginal } from '../fixtures/quick-contextual-lookup'
import { optionsMessages } from '../../src/i18n/messages/options'
import { sidepanelMessages } from '../../src/i18n/messages/sidepanel'

const variants = [
    { locale: 'en', theme: 'light', width: 320, fontSize: 'default', density: 'comfortable' },
    { locale: 'zh-CN', theme: 'dark', width: 360, fontSize: 'large', density: 'compact' },
    { locale: 'en', theme: 'dark', width: 480, fontSize: 'large', density: 'comfortable' },
    { locale: 'zh-CN', theme: 'light', width: 1024, fontSize: 'default', density: 'compact' },
] as const

async function geometry(page: Page, info: TestInfo, name: string) {
    await expect(page.getByRole('listbox').locator('.page-select-item[data-highlighted]')).toHaveCount(1)
    const data = await page.getByRole('listbox').evaluate(node => {
        const rect = node.getBoundingClientRect(), style = getComputedStyle(node)
        const highlighted = node.querySelector('.page-select-item[data-highlighted]')
        if (!highlighted) throw new Error('Expected the current highlighted menu item')
        const item = getComputedStyle(highlighted)
        return { rect: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height }, width: document.documentElement.clientWidth, height: window.innerHeight, font: style.fontSize, border: style.borderTopColor, background: style.backgroundColor, modality: node.closest('.ui-controls')?.getAttribute('data-input-modality'), focus: { outline: item.outlineColor, width: parseFloat(item.outlineWidth), text: item.color, background: item.backgroundColor === 'rgba(0, 0, 0, 0)' ? style.backgroundColor : item.backgroundColor }, theme: document.documentElement.dataset.theme ?? 'system', scheme: matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light', accent: document.documentElement.dataset.accent ?? 'default', fontSize: document.documentElement.dataset.fontSize, density: document.documentElement.dataset.density }
    })
    expect(data.rect.left).toBeGreaterThanOrEqual(8); expect(data.rect.top).toBeGreaterThanOrEqual(8)
    expect(data.rect.right).toBeLessThanOrEqual(data.width - 8); expect(data.rect.bottom).toBeLessThanOrEqual(data.height - 8)
    const luminance = (color: string) => {
        const channels = color.match(/[\d.]+/g)!.slice(0, 3).map(value => Number(value) / 255).map(value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4)
        return .2126 * channels[0]! + .7152 * channels[1]! + .0722 * channels[2]!
    }
    const contrast = (foreground: string, background: string) => {
        const a = luminance(foreground), b = luminance(background)
        return (Math.max(a, b) + .05) / (Math.min(a, b) + .05)
    }
    // Static borders are subtle; keyboard focus stays visible and pointer focus stays neutral.
    if (data.modality === 'keyboard') {
        expect(data.focus.width).toBeGreaterThanOrEqual(2)
        expect(contrast(data.focus.outline, data.focus.background)).toBeGreaterThanOrEqual(3)
    } else {
        expect(data.modality).toBe('pointer')
        expect(data.focus.width).toBe(0)
    }
    expect(contrast(data.focus.text, data.focus.background)).toBeGreaterThanOrEqual(4.5)
    await info.attach(name + '-geometry', { body: JSON.stringify(data), contentType: 'application/json' })
    await page.screenshot({ path: info.outputPath(name + '.png') })
}

for (const variant of variants) {
    test('page controls render in ' + [variant.locale, variant.theme, variant.width, variant.fontSize, variant.density].join('/'), async ({ configureProvider, context, extensionId, server }, info) => {
        await configureProvider({ apiKey: 'sk-ok', language: variant.locale, theme: variant.theme, fontSize: variant.fontSize, density: variant.density })
        const page = await context.newPage(); await page.setViewportSize({ width: variant.width, height: 760 })
        await page.goto('chrome-extension://' + extensionId + '/options.html')
        const copy = optionsMessages[variant.locale]
        const protocol = page.getByRole('combobox', { name: copy['provider.protocol'], exact: true })
        await protocol.focus(); await page.keyboard.press('ArrowDown')
        await expect(page.getByRole('listbox')).toBeVisible()
        await expect(page.getByRole('option', { name: 'OpenAI Chat Completions', exact: true })).toBeFocused()
        await geometry(page, info, 'protocol-menu')
        const selected = page.getByRole('option', { name: 'OpenAI Chat Completions', exact: true })
        const option = page.getByRole('option', { name: 'OpenAI Responses', exact: true })
        const resting = await option.evaluate(node => getComputedStyle(node).backgroundColor)
        await option.hover()
        await expect(option).toHaveCSS('cursor', 'pointer')
        expect(await option.evaluate(node => getComputedStyle(node).backgroundColor)).not.toBe(resting)
        await expect(option).toHaveAttribute('data-state', 'unchecked')
        await expect(selected).toHaveAttribute('data-state', 'checked')
        await expect(selected.locator('.page-select-check svg')).toHaveCount(1)
        await expect(page.locator('#provider-protocol')).toHaveAttribute('data-value', 'openai-chat')
        await page.screenshot({ path: info.outputPath('protocol-hover.png') })
        await page.mouse.move(0, 0)
        await expect(option).toHaveCSS('background-color', resting)
        await expectAccessible(page, info, { surface: 'options', locale: variant.locale, theme: variant.theme, state: 'test-protocol-menu' })
        await page.keyboard.press('Escape')
        await expect(protocol).toBeFocused()

        for (const destination of ['appearance', 'selection', 'sites', 'actions', 'data'] as const) {
            await chooseSettingsDestination(page, destination)
            const groups = page.locator('[data-settings-panel="' + destination + '"] .ui-segments')
            for (const group of await groups.all()) {
                const bounds = await group.evaluate(node => {
                    const rect = node.getBoundingClientRect(), parent = node.parentElement!.getBoundingClientRect()
                    const spans = [...node.querySelectorAll('.ui-segment > span')].map(item => ({ text: item.textContent, rect: (() => { const rect = item.getBoundingClientRect(); return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height } })(), style: getComputedStyle(item).wordBreak }))
                    return { rect: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height }, parent: { left: parent.left, top: parent.top, right: parent.right, bottom: parent.bottom, width: parent.width, height: parent.height }, spans, scroll: node.scrollWidth, client: node.clientWidth }
                })
                expect(bounds.rect.width).toBeLessThanOrEqual(bounds.parent.width)
                expect(bounds.scroll).toBeLessThanOrEqual(bounds.client)
                for (const span of bounds.spans) {
                    expect(span.rect.left).toBeGreaterThanOrEqual(bounds.rect.left)
                    expect(span.rect.right).toBeLessThanOrEqual(bounds.rect.right)
                    expect(span.style).toBe('normal')
                }
            }
        }
        await expect(page.getByText(copy['import.noFile'], { exact: true })).toHaveCount(1)
        await page.screenshot({ path: info.outputPath('data-controls.png') })

        const panel = await context.newPage(); await panel.setViewportSize({ width: variant.width === 1024 ? 480 : variant.width, height: 640 })
        await panel.goto('chrome-extension://' + extensionId + '/sidepanel.html')
        const from = panel.getByRole('combobox', { name: sidepanelMessages[variant.locale]['field.from'], exact: true })
        await from.click(); await geometry(panel, info, 'panel-language-menu')
        await expectAccessible(panel, info, { surface: 'sidepanel', locale: variant.locale, theme: variant.theme, state: 'test-language-menu' })
        await panel.keyboard.press('Escape')
        await panel.getByRole('button', { name: variant.locale === 'en' ? 'Vocabulary' : '生词本', exact: true }).click()
        await panel.locator('.generation-trigger').click()
        await expect(panel.locator('.generation-fields .ui-segments')).toBeVisible()
        await panel.screenshot({ path: info.outputPath('generation-segments.png') })
        expect(server.requests).toHaveLength(0)
    })
}

test('fractional Task menu reaches long first and last models and preserves both layers', async ({ configureProvider, context, extensionId, server }, info) => {
    await configureProvider({ apiKey: 'sk-ok', language: 'en', theme: 'dark', fontSize: 'large', density: 'compact' })
    const page = await context.newPage(); await page.setViewportSize({ width: 321, height: 568 })
    await page.goto('chrome-extension://' + extensionId + '/sidepanel.html')
    await expect(page.locator('.workbench')).toBeVisible()
    await page.evaluate(async () => {
        const { settings }: { settings: Settings } = await chrome.storage.local.get('settings')
        settings.providers[0]!.models = Array.from({ length: 50 }, (_, index) => ({ id: 'v:model-' + String(index).padStart(2, '0') + '-' + '长模型名称'.repeat(30), generationPreferences: { reasoning: { mode: 'provider-default' as const } } }))
        settings.providers[0]!.defaultModelId = settings.providers[0]!.models[0]!.id
        settings.revision += 1
        await chrome.storage.local.set({ settings })
        document.querySelector<HTMLElement>('.workbench')!.style.width = '320.5px'
    })
    await openTaskOptions(page)
    const parent = page.getByRole('dialog', { name: 'Task options', exact: true })
    const model = parent.getByRole('combobox', { name: 'Model', exact: true })
    await expect(model).toHaveAttribute('data-value', /^v:model-00-/)
    const valueBounds = await model.locator('.page-select-value').evaluate(node => {
        const rect = node.getBoundingClientRect(), style = getComputedStyle(node)
        const arrow = node.parentElement!.querySelector('.page-select-arrow')!.getBoundingClientRect()
        return { right: rect.right, arrowLeft: arrow.left, clipped: node.scrollWidth > node.clientWidth, overflow: style.overflow, ellipsis: style.textOverflow }
    })
    expect(valueBounds.clipped).toBe(true)
    expect(valueBounds.overflow).toBe('hidden'); expect(valueBounds.ellipsis).toBe('ellipsis')
    expect(valueBounds.right).toBeLessThanOrEqual(valueBounds.arrowLeft)
    await model.focus(); await page.keyboard.press('ArrowDown')
    const menu = page.getByRole('listbox')
    await expect(menu).toBeVisible(); await expect(menu.getByRole('option').first()).toBeFocused()
    await expect(menu.locator('[role="option"][tabindex="0"]')).toHaveCount(1)
    await expect(menu.locator('[role="option"][tabindex="0"]')).toBeFocused()
    await page.keyboard.press('End'); const last = menu.getByRole('option').last()
    await expect(last).toBeFocused(); await expect(last).toBeInViewport()
    await expect(menu.locator('[role="option"][tabindex="0"]')).toHaveCount(1)
    await expect(menu.locator('[role="option"][tabindex="0"]')).toBeFocused()
    await geometry(page, info, 'fractional-model-last')
    await page.keyboard.press('Home'); await expect(menu.getByRole('option').first()).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(parent).toBeVisible(); await expect(model).toBeFocused()
    await model.click(); await expect(menu).toBeVisible()
    await expect(menu.getByRole('option').first()).toBeFocused()
    await page.keyboard.press('End'); await expect(menu.getByRole('option').last()).toBeFocused()
    const title = await menu.getByRole('option').last().getAttribute('title')
    await page.keyboard.press('Enter')
    await expect(menu).toBeHidden(); await expect(parent).toBeVisible(); await expect(model).toHaveAttribute('title', title!)
    await expect(model).toBeFocused()
    expect(server.requests).toHaveLength(0)
})

test('custom accent, system theme and forced colors preserve the menu value', async ({ configureProvider, context, extensionId, server }, info) => {
    await configureProvider({ apiKey: 'sk-ok', language: 'en', theme: 'system', fontSize: 'large', density: 'compact' })
    const page = await context.newPage(); await page.setViewportSize({ width: 360, height: 640 })
    await page.emulateMedia({ colorScheme: 'light' })
    await page.goto('chrome-extension://' + extensionId + '/options.html')
    const protocol = page.locator('#provider-protocol')
    await protocol.click(); await geometry(page, info, 'system-light-menu')
    const selected = page.getByRole('option', { name: 'OpenAI Chat Completions', exact: true })
    const originalAccent = await selected.evaluate(node => getComputedStyle(node).color)
    await page.keyboard.press('Escape')
    await page.evaluate(async () => {
        const { settings }: { settings: Settings } = await chrome.storage.local.get('settings')
        settings.appearance.accentColor = '#aa00ff'; settings.revision += 1
        await chrome.storage.local.set({ settings })
    })
    await expect(page.locator('html')).toHaveAttribute('data-accent', 'custom')
    await protocol.click(); await geometry(page, info, 'custom-light-menu')
    expect(await selected.evaluate(node => getComputedStyle(node).color)).not.toBe(originalAccent)
    await page.emulateMedia({ colorScheme: 'dark' }); await geometry(page, info, 'system-dark-menu')
    await expectAccessible(page, info, { surface: 'options', locale: 'en', theme: 'dark', state: 'test-custom-accent-menu' })
    await expect(protocol).toHaveAttribute('data-value', 'openai-chat')
    await page.emulateMedia({ forcedColors: 'active' })
    await expect(page.getByRole('listbox')).toBeVisible()
    const hover = page.getByRole('option', { name: 'OpenAI Responses', exact: true })
    await hover.hover()
    await expect(hover).toHaveCSS('forced-color-adjust', 'none')
    const forced = await hover.evaluate(node => ({ background: getComputedStyle(node).backgroundColor, color: getComputedStyle(node).color }))
    expect(forced.background).not.toBe('rgba(0, 0, 0, 0)'); expect(forced.color).not.toBe(forced.background)
    await expect(protocol).toHaveAttribute('data-value', 'openai-chat')
    await page.screenshot({ path: info.outputPath('forced-colors-menu.png') })
    await page.keyboard.press('Escape'); await expect(protocol).toBeFocused()
    await expect(page.locator('.save-area button')).toBeDisabled()
    expect(server.requests).toHaveLength(0)
})

test('an open navigation menu yields focus to the visible wide target at the breakpoint', async ({ configureProvider, context, extensionId }) => {
    await configureProvider({ apiKey: 'sk-ok', language: 'en' })
    const page = await context.newPage(); await page.setViewportSize({ width: 320, height: 640 })
    await page.goto('chrome-extension://' + extensionId + '/options.html')
    await chooseSettingsDestination(page, 'appearance')
    const picker = page.getByRole('combobox', { name: 'Settings section', exact: true })
    await picker.focus(); await page.keyboard.press('ArrowDown'); await expect(page.getByRole('listbox')).toBeVisible()
    await expect(page.getByRole('option', { name: 'Appearance', exact: true })).toBeFocused()
    await page.setViewportSize({ width: 1024, height: 760 })
    await expect(page.getByRole('listbox')).toBeHidden()
    await expect(page.locator('[data-settings-destination="appearance"]')).toBeFocused()
    await page.setViewportSize({ width: 320, height: 640 })
    await expect(picker).toBeFocused()
})

test('source title is the single original speech entry and result speech uses its own language', async ({ configureProvider, context, extensionId, server }) => {
    await recordPageSpeech(context)
    await configureProvider({ apiKey: 'sk-ok', language: 'en' })
    const page = await context.newPage()
    await page.goto('chrome-extension://' + extensionId + '/sidepanel.html')
    const original = 'source speech sample.'
    await page.locator('#workbench-input').fill(original)
    await choosePageSelect(page.getByRole('combobox', { name: 'From', exact: true }), 'en')
    await page.getByRole('button', { name: 'Translate', exact: true }).click()
    await expect(page.locator('main')).toHaveAttribute('data-status', 'completed')
    const result = await page.locator('.translation-result').textContent()
    await expect(page.getByRole('button', { name: 'Listen to original', exact: true })).toHaveCount(1)
    await page.getByRole('button', { name: 'Listen to original', exact: true }).click()
    await expect.poll(() => pageSpeech(page)).toHaveLength(1)
    expect((await pageSpeech(page))[0]).toMatchObject({ text: original, lang: 'en-US' })
    await openResultOptions(page)
    await expect(page.getByRole('dialog', { name: 'Result options', exact: true }).getByRole('button', { name: 'Listen to original', exact: true })).toHaveCount(0)
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: 'Stop reading', exact: true }).click()
    await expect.poll(async () => (await pageSpeech(page))[0]?.cancelled).toBe(true)
    await page.getByRole('button', { name: 'Listen', exact: true }).click()
    await expect.poll(() => pageSpeech(page)).toHaveLength(2)
    expect((await pageSpeech(page))[1]).toMatchObject({ text: result, lang: 'zh-CN' })
    await page.getByRole('button', { name: 'Stop reading', exact: true }).click()
    await expect.poll(async () => (await pageSpeech(page))[1]?.cancelled).toBe(true)
    await expect(page.getByRole('button', { name: 'Listen to original', exact: true })).toHaveCount(1)
    expect(server.requests).toHaveLength(1)
})

test('typing in a text field that was clicked shows no keyboard ring', async ({ configureProvider, context, extensionId, openFixturePage }) => {
    await configureProvider({ apiKey: 'sk-context', language: 'en', quickCard: { startPinned: true } })
    const ring = (field: Locator) => field.evaluate(node => getComputedStyle(node).outlineStyle)
    const check = async (page: Page, field: Locator, keys: readonly string[]) => {
        await field.click(); await expect(field).toBeFocused()
        for (const key of keys) { await page.keyboard.press(key); expect(await ring(field), key).toBe('none') }
        await page.keyboard.press('Shift+Tab'); await expect(field).not.toBeFocused()
        await page.keyboard.press('Tab'); await expect(field).toBeFocused(); expect(await ring(field)).toBe('solid')
        await page.keyboard.press('ArrowLeft'); expect(await ring(field)).toBe('solid')
        await field.click(); expect(await ring(field)).toBe('none')
    }
    const typing = ['a', 'Space', 'b', 'ArrowLeft', 'Home', 'End', 'Enter']
    const panel = await context.newPage()
    await panel.goto('chrome-extension://' + extensionId + '/sidepanel.html')
    await check(panel, panel.locator('#workbench-input'), typing)
    await panel.locator('.workspace-tabs button').nth(1).click()
    await check(panel, panel.locator('.record-search input'), typing)
    const options = await context.newPage()
    await options.goto('chrome-extension://' + extensionId + '/options.html')
    await chooseSettingsDestination(options, 'providers')
    await check(options, options.getByLabel('Provider name', { exact: true }), ['a', 'Space', 'ArrowLeft', 'Home', 'End'])

    const page = await openFixturePage('quick-contextual')
    await chooseQuickSource(page, '#source')
    await expect(card(page)).toHaveAttribute('data-status', 'completed')
    await check(page, quickOriginal(page), ['ArrowRight', 'Shift+ArrowRight', 'Home', 'End'])
})

test('the focus never takes the shadow of a list, a tab or a search field', async ({ configureProvider, context, extensionId }) => {
    await configureProvider({ apiKey: 'sk-ok', language: 'en' })
    const shadow = (part: Locator) => part.evaluate(node => getComputedStyle(node).boxShadow)
    const panel = await context.newPage(); await panel.setViewportSize({ width: 400, height: 560 })
    await panel.goto('chrome-extension://' + extensionId + '/sidepanel.html')
    const from = panel.getByRole('combobox', { name: 'From', exact: true }), list = panel.locator('.page-select-content')
    for (const open of [() => from.click(), () => from.press('ArrowDown')]) {
        await open(); await expect(list).toBeVisible()
        const box = (await list.boundingBox())!, resting = await shadow(list)
        expect(resting).not.toBe('none')
        await panel.mouse.move(box.x + 60, box.y + 197); await panel.mouse.move(box.x + 60, box.y + 200)
        await expect(list.locator('.page-select-item:hover')).toBeFocused(); expect(await shadow(list)).toBe(resting)
        // The row leaves the resting mouse, and Radix moves the focus from the row to the list.
        await panel.mouse.wheel(0, 100)
        await expect(list).toBeFocused(); expect(await shadow(list)).toBe(resting)
        await panel.keyboard.press('Escape'); await expect(list).toBeHidden(); await panel.mouse.move(1, 1)
    }
    const history = panel.locator('.workspace-tabs button').nth(1), search = panel.locator('.record-search input')
    await history.click(); await expect(history).toBeFocused()
    await expect(history).not.toHaveCSS('box-shadow', 'none')
    const resting = await shadow(search)
    expect(resting).not.toBe('none')
    await search.click(); await expect(search).toBeFocused(); expect(await shadow(search)).toBe(resting)
})
