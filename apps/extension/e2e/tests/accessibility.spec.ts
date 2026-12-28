import type { Settings } from '@limid/contracts'
import { chromium, test as engineTest, type Page } from '@playwright/test'
import { settingsDestinationLabel, type SettingsDestination } from '../../src/features/settings/general-groups'
import { commonMessages } from '../../src/i18n/messages/common'
import { optionsMessages } from '../../src/i18n/messages/options'
import { sidepanelMessages } from '../../src/i18n/messages/sidepanel'
import { analyzeAccessibility, cutFocusRing, expectAccessible, placeholderContrast } from '../fixtures/accessibility'
import { expect, tabToControl, test } from '../fixtures/extension'
import { chooseSettingsDestination } from '../fixtures/options-navigation'
import { chooseThemePart, editThemeColor, themeColorTrigger } from '../fixtures/theme-color'

const variants = [
    { locale: 'en', theme: 'light' },
    { locale: 'en', theme: 'dark' },
    { locale: 'zh-CN', theme: 'light' },
    { locale: 'zh-CN', theme: 'dark' },
] as const
type Variant = typeof variants[number]
const sentence = 'A clear sentence for the accessibility check.'

const storedSettings = (page: Page): Promise<Settings> => page.evaluate(async () => (await chrome.storage.local.get('settings')).settings as Settings)

async function expectDocument(page: Page, variant: Variant, title: string): Promise<void> {
    await expect(page.locator('html')).toHaveAttribute('lang', variant.locale)
    await expect(page.locator('html')).toHaveAttribute('data-theme', variant.theme)
    await expect(page).toHaveTitle(title)
}

async function expectOptionsState(page: Page, variant: Variant, destination: SettingsDestination): Promise<void> {
    const messages = optionsMessages[variant.locale]
    await expectDocument(page, variant, messages['doc.title'])
    await expect(page.getByRole('heading', { name: messages[settingsDestinationLabel(destination)], level: 2, exact: true })).toBeVisible()
    if (destination === 'providers') {
        await expect(page.getByRole('combobox', { name: messages['providers.choose'], exact: true })).toHaveAttribute("data-value", 'e2e')
        await expect(page.getByRole('textbox', { name: messages['provider.name'], exact: true })).toHaveValue('E2E provider')
        await expect(page.getByRole('textbox', { name: messages['provider.modelId'], exact: true })).toHaveValue('gpt-4o-mini')
        await expect(page.getByRole('list', { name: messages['provider.configuredModels'], exact: true }).getByRole('listitem')).toHaveCount(1)
    } else if (destination === 'translation') {
        await expect(page.getByRole('combobox', { name: messages['general.sourceLanguage'], exact: true })).toHaveAttribute("data-value", 'auto')
        await expect(page.getByRole('combobox', { name: messages['general.targetLanguage'], exact: true })).toHaveAttribute("data-value", 'zh-Hans')
        await expect(page.getByRole('checkbox', { name: messages['results.markdown'], exact: true })).toBeChecked()
    } else if (destination === 'appearance') {
        await expect(page.getByRole('radiogroup', { name: messages['appearance.theme'], exact: true }).locator('input[value="' + variant.theme + '"]')).toBeChecked()
        await expect(page.getByRole('combobox', { name: messages['appearance.language'], exact: true })).toHaveAttribute("data-value", variant.locale)
        await expect(page.getByRole('combobox', { name: messages['appearance.fontSize'], exact: true })).toHaveAttribute("data-value", 'default')
        await expect(page.locator('input[name="density"][value="comfortable"]')).toBeChecked()
        await expect(themeColorTrigger(page)).toHaveAttribute('data-accent', 'default')
    } else if (destination === 'actions') {
        await expect(page.getByRole('combobox', { name: messages['actions.choose'], exact: true })).toHaveAttribute("data-value", 'translate')
        await expect(page.getByRole('textbox', { name: messages['action.name'], exact: true })).toBeDisabled()
        await expect(page.locator('input[name="action-format-translate"][value="inherit"]')).toBeChecked()
    }
}

engineTest('axe engine detects labels and color contrast, then accepts the corrected HTML', async ({ browserName }, info) => {
    expect(browserName).toBe('chromium')
    const browser = await chromium.launch({ channel: 'chromium', headless: true })
    try {
        const context = await browser.newContext()
        const page = await context.newPage()
        await page.setContent('<!doctype html><html lang="en"><head><title>Axe engine self-check</title></head><body style="background:#fff;color:#000;font:16px Arial"><main><h1>Engine self-check</h1><input id="unlabelled" type="text"><p id="contrast" style="color:#aaa">Visible low contrast text</p></main></body></html>')
        await expect(page.locator('#unlabelled')).toBeVisible()
        await expect(page.locator('#contrast')).toBeVisible()
        const bad = await analyzeAccessibility(page, info, { surface: 'engine-self-check', locale: 'en', theme: 'light', state: 'unlabelled-low-contrast' })
        expect(bad.violations.map(rule => rule.id)).toEqual(expect.arrayContaining(['label', 'color-contrast']))
        expect(bad.violations.find(rule => rule.id === 'label')?.nodes.map(node => node.target)).toContainEqual(['#unlabelled'])
        expect(bad.violations.find(rule => rule.id === 'color-contrast')?.nodes.map(node => node.target)).toContainEqual(['#contrast'])
        expect(bad.incomplete.map(rule => rule.id)).not.toContain('color-contrast')

        await page.setContent('<!doctype html><html lang="en"><head><title>Axe engine self-check</title></head><body style="background:#fff;color:#000;font:16px Arial"><main><h1>Engine self-check</h1><label for="labelled">Example input</label><input id="labelled" type="text"><p id="contrast">Visible high contrast text</p></main></body></html>')
        await expect(page.getByRole('textbox', { name: 'Example input', exact: true })).toBeVisible()
        await expectAccessible(page, info, { surface: 'engine-self-check', locale: 'en', theme: 'light', state: 'labelled-high-contrast' })
    } finally {
        await browser.close()
    }
})

for (const variant of variants) {
    test('Options WCAG states ' + variant.locale + ' ' + variant.theme, async ({ configureProvider, context, extensionId, server }, info) => {
        await configureProvider({ apiKey: 'sk-ok', language: variant.locale, theme: variant.theme })
        const page = await context.newPage()
        await page.setViewportSize({ width: 1280, height: 800 })
        await page.goto('chrome-extension://' + extensionId + '/options.html')
        await chooseSettingsDestination(page, 'providers')
        await expectOptionsState(page, variant, 'providers')
        const baseline = await storedSettings(page)
        for (const destination of ['providers', 'translation', 'appearance', 'actions'] as const) {
            await test.step(destination, async () => {
                await chooseSettingsDestination(page, destination)
                await expectOptionsState(page, variant, destination)
                await expectAccessible(page, info, { ...variant, surface: 'options', state: destination })
                if (destination !== 'appearance') return
                await page.screenshot({ path: info.outputPath('options-appearance-' + variant.locale + '-' + variant.theme + '.png') })
                await editThemeColor(page, async popover => {
                    await chooseThemePart(popover, 'tint')
                    await expectAccessible(page, info, { ...variant, surface: 'options', state: 'theme-color' })
                })
            })
        }
        expect(await storedSettings(page)).toEqual(baseline)
        expect(server.requests).toHaveLength(0)
    })

    test('Side Panel WCAG states ' + variant.locale + ' ' + variant.theme, async ({ configureProvider, context, extensionId, server }, info) => {
        await configureProvider({ apiKey: 'sk-ok', language: variant.locale, theme: variant.theme })
        const page = await context.newPage()
        await page.setViewportSize({ width: 360, height: 800 })
        await page.goto('chrome-extension://' + extensionId + '/sidepanel.html')
        const messages = sidepanelMessages[variant.locale]
        const source = page.getByRole('textbox', { name: messages['field.text'], exact: true })
        await expect(source).toBeEnabled()
        await expect(source).toHaveValue('')
        await expectDocument(page, variant, messages['doc.title'])
        await expect(page.locator('main')).toHaveAttribute('data-status', 'idle')
        const baseline = await storedSettings(page)
        await expectAccessible(page, info, { ...variant, surface: 'sidepanel', state: 'empty-workspace' })

        const navigation = page.getByRole('navigation', { name: messages['nav.label'], exact: true })
        const history = navigation.getByRole('button', { name: messages['nav.history'], exact: true })
        await history.click()
        await expect(history).toHaveAttribute('aria-current', 'page')
        await expect(page.locator('.empty-inline')).toContainText(messages['history.empty'])
        await expectAccessible(page, info, { ...variant, surface: 'sidepanel', state: 'empty-history-before-translation' })

        const vocabulary = navigation.getByRole('button', { name: messages['nav.vocabulary'], exact: true })
        await vocabulary.click()
        await expect(vocabulary).toHaveAttribute('aria-current', 'page')
        await expect(page.locator('.empty-inline')).toContainText(messages['vocabulary.empty'])
        await expectAccessible(page, info, { ...variant, surface: 'sidepanel', state: 'empty-vocabulary' })

        await navigation.getByRole('button', { name: messages['nav.workspaceLabel'], exact: true }).click()
        await expect(source).toHaveValue('')
        const trigger = page.locator('.task-options-trigger')
        await expect(trigger).toBeEnabled()
        await tabToControl(page, trigger)
        await page.keyboard.press('Enter')
        const task = page.getByRole('dialog', { name: messages['task.options'], exact: true })
        await expect(task).toBeVisible()
        const action = task.getByRole('combobox', { name: messages['field.action'], exact: true })
        await expect(action).toBeFocused()
        await expect(action).toHaveAttribute("data-value", 'translate')
        await expect(task.getByRole('combobox', { name: messages['field.provider'], exact: true })).toHaveAttribute("data-value", 'e2e')
        await expect(task.getByRole('combobox', { name: messages['field.model'], exact: true })).toHaveAttribute("data-value", 'gpt-4o-mini')
        await expectAccessible(page, info, { ...variant, surface: 'sidepanel', state: 'task-popover' })
        await page.keyboard.press('Escape')
        await expect(task).toBeHidden()
        await expect(trigger).toBeFocused()
        expect(server.requests).toHaveLength(0)

        await source.fill(sentence)
        await page.getByRole('button', { name: messages['run.translate'], exact: true }).click()
        await expect(page.locator('main')).toHaveAttribute('data-status', 'completed')
        await expect(page.locator('.translation-result')).not.toBeEmpty()
        await expect(page.locator('.result-actions').getByRole('button', { name: commonMessages[variant.locale]['action.copy'], exact: true })).toBeEnabled()
        await expectAccessible(page, info, { ...variant, surface: 'sidepanel', state: 'completed-translation' })
        await page.screenshot({ path: info.outputPath('panel-completed-' + variant.locale + '-' + variant.theme + '.png') })
        expect(await storedSettings(page)).toEqual(baseline)
        expect(server.requests).toHaveLength(1)
    })
}

test('Options narrow Chinese dark Appearance WCAG', async ({ configureProvider, context, extensionId, server }, info) => {
    const variant = { locale: 'zh-CN', theme: 'dark' } as const
    await configureProvider({ apiKey: 'sk-ok', language: variant.locale, theme: variant.theme })
    const page = await context.newPage()
    await page.setViewportSize({ width: 360, height: 800 })
    await page.goto('chrome-extension://' + extensionId + '/options.html')
    await chooseSettingsDestination(page, 'providers')
    await expectOptionsState(page, variant, 'providers')
    const baseline = await storedSettings(page)
    const picker = page.getByRole('combobox', { name: optionsMessages[variant.locale]['nav.choose'], exact: true })
    await expect(picker).toBeVisible()
    await chooseSettingsDestination(page, 'appearance')
    await expect(picker).toHaveAttribute("data-value", 'appearance')
    await expectOptionsState(page, variant, 'appearance')
    await expectAccessible(page, info, { ...variant, surface: 'options', state: 'narrow-appearance' })
    await page.screenshot({ path: info.outputPath('options-narrow-zh-CN-dark.png') })
    expect(await storedSettings(page)).toEqual(baseline)
    expect(server.requests).toHaveLength(0)
})

for (const entry of ['button', 'shortcut'] as const) {
    test('Side Panel keeps keyboard focus when a translation starts from the ' + entry, async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-ok', language: 'en', theme: 'light' })
        const page = await context.newPage()
        await page.setViewportSize({ width: 360, height: 800 })
        await page.goto('chrome-extension://' + extensionId + '/sidepanel.html')
        const source = page.getByRole('textbox', { name: sidepanelMessages.en['field.text'], exact: true })
        const heading = page.getByRole('heading', { name: sidepanelMessages.en['result.title'], level: 2, exact: true })
        const main = page.locator('main'), run = page.locator('.run-bar > .primary'), stop = page.locator('.result-stop')
        const start = async (): Promise<void> => {
            await source.focus()
            if (entry === 'button') await tabToControl(page, run)
            await page.keyboard.press(entry === 'button' ? 'Enter' : 'Control+Enter')
        }
        await expect(source).toBeEnabled()
        await source.fill(sentence)
        const release = server.holdNextStream()
        try {
            await start()
            await expect(main).toHaveAttribute('data-status', 'streaming')
            await expect(heading).toBeFocused()
            await tabToControl(page, stop)
            await page.keyboard.press('Enter')
            await expect(main).toHaveAttribute('data-status', 'cancelled')
            await expect(heading).toBeFocused()
        } finally { release() }
        await start()
        await expect(main).toHaveAttribute('data-status', 'completed')
        await expect(heading).toBeFocused()
        expect(server.requests).toHaveLength(2)
    })
}

for (const theme of ['light', 'dark'] as const) {
    test('Placeholder text is readable ' + theme, async ({ configureProvider, context, extensionId }) => {
        await configureProvider({ apiKey: 'sk-ok', language: 'en', theme })
        const page = await context.newPage()
        await page.goto('chrome-extension://' + extensionId + '/sidepanel.html')
        const source = page.getByRole('textbox', { name: sidepanelMessages.en['field.text'], exact: true })
        await expect(source).toBeEnabled()
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
        expect(await placeholderContrast(source)).toBeGreaterThanOrEqual(4.5)
        await page.goto('chrome-extension://' + extensionId + '/options.html')
        const temperature = page.getByRole('spinbutton', { name: optionsMessages.en['preferences.temperature'], exact: true })
        await expect(temperature).toHaveAttribute('placeholder', /.+/)
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
        expect(await placeholderContrast(temperature)).toBeGreaterThanOrEqual(4.5)
    })
}

test('Focus rings are drawn whole in lists, popovers and scroll areas', async ({ configureProvider, context, extensionId }) => {
    await configureProvider({ apiKey: 'sk-ok', language: 'en', theme: 'light' })
    const messages = sidepanelMessages.en
    const page = await context.newPage()
    await page.setViewportSize({ width: 360, height: 640 })
    await page.goto('chrome-extension://' + extensionId + '/sidepanel.html')
    await expect(page.getByRole('textbox', { name: messages['field.text'], exact: true })).toBeEnabled()
    const trigger = page.locator('.task-options-trigger')
    await tabToControl(page, trigger)
    await page.keyboard.press('Tab')
    await expect(page.getByRole('region', { name: messages['result.label'], exact: true })).toBeFocused()
    expect(await cutFocusRing(page)).toEqual([])
    await page.keyboard.press('Shift+Tab')
    await page.keyboard.press('Enter')
    const task = page.getByRole('dialog', { name: messages['task.options'], exact: true })
    for (const field of ['field.action', 'field.provider', 'field.model'] as const) {
        await expect(task.getByRole('combobox', { name: messages[field], exact: true })).toBeFocused()
        expect(await cutFocusRing(page), field).toEqual([])
        await page.keyboard.press('Tab')
    }
    await page.keyboard.press('Escape')
    await page.getByRole('textbox', { name: messages['field.text'], exact: true }).fill(sentence)
    await page.locator('.run-bar > .primary').click()
    await expect(page.locator('main')).toHaveAttribute('data-status', 'completed')
    for (const view of ['nav.history', 'nav.vocabulary'] as const) {
        await page.getByRole('navigation', { name: messages['nav.label'], exact: true }).getByRole('button', { name: messages[view], exact: true }).click()
        const list = page.locator('.record-scroll:visible')
        await expect(list).toHaveAccessibleName(messages[view])
        await tabToControl(page, list)
        expect(await cutFocusRing(page), view).toEqual([])
        if (view === 'nav.vocabulary') continue
        for (const control of ['.record-list button[aria-expanded]', '.record-list button[aria-pressed]', '.record-list-end button']) {
            await tabToControl(page, page.locator(control))
            expect(await cutFocusRing(page), control).toEqual([])
        }
    }

    await page.goto('chrome-extension://' + extensionId + '/options.html')
    const picker = page.getByRole('combobox', { name: optionsMessages.en['nav.choose'], exact: true })
    await expect(picker).toBeVisible()
    await tabToControl(page, picker)
    await page.keyboard.press('Enter')
    for (const destination of ['providers', 'actions', 'translation'] as const) {
        await expect(page.getByRole('option', { name: optionsMessages.en[settingsDestinationLabel(destination)], exact: true })).toBeFocused()
        expect(await cutFocusRing(page), destination).toEqual([])
        await page.keyboard.press('ArrowDown')
    }
    await page.keyboard.press('Escape')
    await chooseSettingsDestination(page, 'privacy')
    await expect(picker).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(page.getByRole('button', { name: 'Withdraw', exact: true })).toBeFocused()
    expect(await cutFocusRing(page), 'privacy').toEqual([])
})
