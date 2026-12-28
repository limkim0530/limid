import { chooseBackupFile, choosePageSelect, pageSelectOptions } from '../fixtures/page-controls'
import { chooseGeneralGroup, chooseSettingsDestination } from '../fixtures/options-navigation'
import { showRecordDetails } from '../fixtures/panel-records'
import type { HistoryItemV1, Locale, Settings, VocabularyItemV1 } from '@limid/contracts'
import type { BrowserContext, Page } from '@playwright/test'
import { optionsMessages } from '../../src/i18n/messages/options'
import { quickMessages } from '../../src/i18n/messages/quick'
import { sidepanelMessages } from '../../src/i18n/messages/sidepanel'
import { card, expect, resizeViewport, test } from '../fixtures/extension'
import { chooseQuickControlSource, chooseQuickSource } from '../fixtures/navigation'

const names = [
    { id: 'translate', en: 'Translate', 'zh-CN': '翻译' },
    { id: 'polish', en: 'Polish', 'zh-CN': '润色' },
    { id: 'summarize', en: 'Summarize', 'zh-CN': '总结' },
    { id: 'analyze', en: 'Analyze', 'zh-CN': '分析' },
    { id: 'big-bang', en: 'Big Bang', 'zh-CN': '趣味短文' },
    { id: 'make-sentences', en: 'Make Sentences', 'zh-CN': '逐词造句' },
]
async function options(context: BrowserContext, id: string, locale: Locale = 'en') {
    const page = await context.newPage()
    await page.goto('chrome-extension://' + id + '/options.html')
    await expect(page.locator('html')).toHaveAttribute('lang', locale)
    return page
}
const actionPicker = (page: Page) => page.locator('[data-settings-panel="actions"] [data-settings-item-picker]')
async function save(page: Page, locale: Locale = 'en') {
    const button = page.getByRole('button', { name: optionsMessages[locale]['save.button'], exact: true })
    await button.click()
    await expect(button).toBeDisabled()
}
async function language(page: Page, next: Locale, current: Locale = 'en', persist = true) {
    await chooseGeneralGroup(page, 'appearance')
    await choosePageSelect(page.getByRole('combobox', { name: optionsMessages[current]['appearance.language'], exact: true }), next)
    await expect(page.locator('html')).toHaveAttribute('lang', next)
    if (persist) await save(page, next)
}
const readSettings = (page: Page): Promise<Settings> => page.evaluate(async () => (await chrome.storage.local.get('settings')).settings as Settings)
async function backend(page: Page) {
    return page.evaluate(async () => {
        const history: { payload: { items: HistoryItemV1[] } } = await chrome.runtime.sendMessage({ version: 1, type: 'history.list', payload: { limit: 100 } })
        const vocabulary: { payload: { items: VocabularyItemV1[] } } = await chrome.runtime.sendMessage({ version: 1, type: 'vocabulary.list', payload: { limit: 100 } })
        return { settings: (await chrome.storage.local.get('settings')).settings as Settings, history: history.payload.items, vocabulary: vocabulary.payload.items }
    })
}
async function importFile(page: Page, file: unknown) {
    await chooseGeneralGroup(page, 'data')
    await chooseBackupFile(page.locator('input[type="file"]'), { name: 'current.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(file)) })
    const summary = page.locator('[data-backup-summary]')
    await expect(summary).toBeVisible()
    await summary.getByRole('button', { name: optionsMessages.en['import.run'], exact: true }).click()
    await summary.getByRole('button', { name: optionsMessages.en['import.runNow'], exact: true }).click()
    await expect(page.locator('[data-backup-results]')).toBeVisible()
    await expect(page.locator('[data-backup-results] .alert')).toHaveCount(0)
}
const envelope = (settings: Settings, history?: HistoryItemV1[]) => ({
    format: 'limid-backup', formatVersion: 2, appVersion: '0.1.0',
    exportedAt: new Date(0).toISOString(), includesApiKeys: true, settings, ...(history ? { history } : {}),
})
async function siteDefault(page: Page, actionId: string) {
    await chooseGeneralGroup(page, 'sites')
    await page.getByRole('textbox', { name: optionsMessages.en['sites.overrideInput'], exact: true }).fill('127.0.0.1')
    await page.getByRole('button', { name: optionsMessages.en['sites.overrideAdd'], exact: true }).click()
    await choosePageSelect(page.getByRole('combobox', { name: optionsMessages.en['sites.action'], exact: true }), actionId)
    await save(page)
}

test.describe('immutable localized action names', () => {
    for (const variant of [
        { locale: 'en', theme: 'light', width: 1024, large: false },
        { locale: 'en', theme: 'dark', width: 320, large: true },
        { locale: 'zh-CN', theme: 'light', width: 1024, large: false },
        { locale: 'zh-CN', theme: 'dark', width: 320, large: true },
    ] as const) {
        test('native disabled names, keyboard skip and language preview in ' + variant.locale + '/' + variant.theme + '/' + String(variant.width), async ({ configureProvider, context, extensionId, server }, testInfo) => {
            await configureProvider({ apiKey: 'sk-e2e', language: variant.locale, theme: variant.theme })
            await context.grantPermissions(['clipboard-read', 'clipboard-write'])
            const page = await options(context, extensionId, variant.locale)
            if (variant.large) {
                await chooseGeneralGroup(page, 'appearance')
                await choosePageSelect(page.getByRole('combobox', { name: optionsMessages[variant.locale]['appearance.fontSize'], exact: true }), 'large')
                await save(page, variant.locale)
            }
            await resizeViewport(page, { width: variant.width, height: 800 })
            const before = await readSettings(page)
            await chooseSettingsDestination(page, 'actions')
            await page.getByRole('button', { name: optionsMessages[variant.locale]['actions.order'], exact: true }).click()
            for (const action of names) {
                await choosePageSelect(actionPicker(page), { value: action.id, label: action[variant.locale] })
                const field = page.getByRole('textbox', { name: optionsMessages[variant.locale]['action.name'], exact: true })
                await expect(field).toBeDisabled()
                await expect(field).not.toBeEditable()
                await expect(field).toHaveValue(action[variant.locale])
                const format = page.getByRole('radiogroup', { name: optionsMessages[variant.locale]['action.outputRenderingFormat'], exact: true }).locator('input:checked')
                await format.focus()
                await page.keyboard.press('Shift+Tab')
                await expect(field).not.toBeFocused()
                await page.keyboard.press('Tab')
                await expect(format).toBeFocused()
                await expect(page.getByRole('button', { name: optionsMessages[variant.locale]['actions.moveUp'].replace('{name}', action[variant.locale]), exact: true })).toHaveCount(1)
            }
            expect(await readSettings(page)).toEqual(before)
            const next = variant.locale === 'en' ? 'zh-CN' : 'en'
            await language(page, next, variant.locale, false)
            await chooseSettingsDestination(page, 'actions')
            expect(await pageSelectOptions(actionPicker(page))).toEqual(names.map(action => action[next]))
            expect(await readSettings(page)).toEqual(before)
            await page.screenshot({ path: testInfo.outputPath('disabled-name-preview.png') })
            await save(page, next)
            expect((await readSettings(page)).actions).toEqual(before.actions)
            expect(server.requests).toHaveLength(0)
        })
    }

    test('custom names matching built-ins remain editable and untranslated', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-e2e', language: 'en' })
        const page = await options(context, extensionId)
        await chooseSettingsDestination(page, 'actions')
        const before = (await readSettings(page)).actions
        for (const name of ['Translate', '翻译', 'Big Bang']) {
            await page.getByRole('button', { name: optionsMessages.en['actions.add'], exact: true }).click()
            const field = page.getByRole('textbox', { name: optionsMessages.en['action.name'], exact: true })
            await expect(field).toBeEditable()
            await field.fill(name)
        }
        await save(page)
        const saved = await readSettings(page)
        expect(saved.actions.slice(0, 6)).toEqual(before)
        expect(saved.actions.slice(6).map(action => action.name)).toEqual(['Translate', '翻译', 'Big Bang'])
        await language(page, 'zh-CN')
        await chooseSettingsDestination(page, 'actions')
        expect(await pageSelectOptions(actionPicker(page))).toEqual([...names.map(action => action['zh-CN']), 'Translate', '翻译', 'Big Bang'])
        expect((await readSettings(page)).actions).toEqual(saved.actions)
        expect(server.requests).toHaveLength(0)
    })

    test('actual Worker history search accepts both languages and preserves custom recorded names', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-e2e', language: 'en' })
        const page = await options(context, extensionId)
        const settings = await readSettings(page)
        settings.actions.push({ id: 'custom-archived', name: 'Latest custom name', kind: 'custom', outputRenderingFormat: 'inherit', userTemplate: '{{text}}', overrides: [] })
        const actions = [...names.map(action => ({ id: action.id, name: action.en })), { id: 'constructor', name: 'Translate' }, { id: 'custom-archived', name: 'Old custom name' }]
        const rows: HistoryItemV1[] = actions.map((action, index) => ({
            schemaVersion: 1, id: 'h-' + action.id, dedupeKey: '0'.repeat(64), createdAt: index + 1, updatedAt: index + 10,
            text: 'source-' + String(index), result: 'result-' + String(index), actionId: action.id, actionName: action.name,
            outputRenderingFormat: 'inherit', favorite: action.id === 'translate', sourceLanguage: 'en', targetLanguage: 'ja',
            providerId: 'e2e', providerName: 'Recorded provider', modelId: 'gpt-4o-mini', surface: 'workbench',
        }))
        await importFile(page, envelope(settings, rows))
        const workspace = await context.newPage()
        await workspace.goto('chrome-extension://' + extensionId + '/sidepanel.html')
        await workspace.getByRole('button', { name: sidepanelMessages.en['nav.history'], exact: true }).click()
        await expect(workspace.locator('.history-list > li')).toHaveCount(8)
        const before = await backend(page)
        const search = workspace.getByRole('searchbox', { name: sidepanelMessages.en['history.search'], exact: true })
        for (const [query, count] of [['翻译', 1], ['TRANSLATE', 2], ['趣味短文', 1], ['Big Bang', 1], ['总结', 1], ['Summarize', 1], ['Old custom name', 1], ['Latest custom name', 0]] as const) {
            await search.fill(query)
            await expect(workspace.locator('.history-list > li')).toHaveCount(count)
        }
        await search.fill('')
        await language(page, 'zh-CN')
        await expect(workspace.locator('html')).toHaveAttribute('lang', 'zh-CN')
        await expect(workspace.locator('.history-list > li')).toHaveCount(8)
        for (const action of names) {
            const details = await showRecordDetails(workspace.locator('[data-history-id="h-' + action.id + '"]'))
            await expect(details.locator('.record-meta .badge').first()).toHaveText(action['zh-CN'])
        }
        const customDetails = await showRecordDetails(workspace.locator('[data-history-id="h-custom-archived"]'))
        await expect(customDetails).toContainText('Old custom name')
        expect((await backend(page)).history).toEqual(before.history)
        expect((await backend(page)).vocabulary).toEqual(before.vocabulary)
        expect(server.requests).toHaveLength(0)
    })

    test('renamed built-ins fail before current Settings or mixed backup data can change', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-e2e', language: 'en' })
        const page = await options(context, extensionId)
        const before = await backend(page)
        const bad = structuredClone(before.settings)
        bad.actions[0]!.name = '翻译'
        const response: { type: string; payload: { error: { reason: string } } } = await page.evaluate(payload => chrome.runtime.sendMessage({ version: 1, type: 'management.settings.save', payload }), bad)
        expect(response).toMatchObject({ type: 'error', payload: { error: { reason: 'builtin-name-fixed' } } })
        await chooseGeneralGroup(page, 'data')
        await chooseBackupFile(page.locator('input[type="file"]'), { name: 'invalid-name.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(envelope(bad, []))) })
        await expect(page.locator('[data-backup-summary]')).toHaveCount(0)
        await expect(page.locator('[data-backup-segment="import"] [role="alert"]')).toBeVisible()
        expect(await backend(page)).toEqual(before)
        expect(server.requests).toHaveLength(0)
    })

    for (const layout of ['standard', 'compact'] as const) {
        test('saved language updates and navigation keep the control task in ' + layout, async ({ configureProvider, context, extensionId, openFixturePage, server }) => {
            await configureProvider({ apiKey: 'sk-e2e', language: 'en', quickCard: { layout, startPinned: true } })
            const page = await openFixturePage('navigation-b')
            const text = await page.locator('#first').inputValue()
            await chooseQuickControlSource(page, '#first', 0, text.length)
            await expect(card(page)).toHaveAttribute('data-status', 'completed')
            const original = await card(page).locator('.ai-card__result').textContent()
            const settingsPage = await options(context, extensionId)
            const before = await backend(settingsPage)
            await language(settingsPage, 'zh-CN')
            await expect(page.locator('limid-quick-ui')).toHaveAttribute('lang', 'zh-CN')
            await expect(card(page)).toHaveAttribute('data-layout', 'standard')
            await page.bringToFront()
            const picker = card(page).locator('.ai-card__picker')
            await expect(picker).toHaveAttribute('data-value', 'translate')
            await picker.click()
            await expect(card(page).locator('.ai-card__menu [data-value]')).toHaveText(names.map(action => action['zh-CN']))
            await page.keyboard.press('Escape')
            await expect(card(page).locator('.ai-card__result')).toHaveText(original ?? '')
            expect(server.requests).toHaveLength(1)
            expect((await backend(settingsPage)).history).toEqual(before.history)
            expect((await backend(settingsPage)).vocabulary).toEqual(before.vocabulary)
            await page.bringToFront()
            await chooseQuickSource(page, '#a')
            await expect(card(page)).toHaveAttribute('data-status', 'completed')
            expect(server.requests).toHaveLength(2)
            await card(page).getByRole('button', { name: quickMessages['zh-CN']['session.back'], exact: true }).click()
            await expect(card(page).locator('.ai-card__result')).toHaveText(original ?? '')
            expect(server.requests).toHaveLength(2)
        })
    }

    test('a custom default keeps its archived old name after rename, language Save and Back', async ({ configureProvider, context, extensionId, openFixturePage, server }) => {
        await configureProvider({ apiKey: 'sk-e2e', language: 'en', quickCard: { startPinned: true } })
        const settingsPage = await options(context, extensionId)
        await chooseSettingsDestination(settingsPage, 'actions')
        await settingsPage.getByRole('button', { name: optionsMessages.en['actions.add'], exact: true }).click()
        await settingsPage.getByRole('textbox', { name: optionsMessages.en['action.name'], exact: true }).fill('Old custom name')
        await save(settingsPage)
        const custom = (await readSettings(settingsPage)).actions.find(action => action.kind === 'custom')!
        await siteDefault(settingsPage, custom.id)
        const page = await openFixturePage('navigation-b')
        await chooseQuickSource(page, '#a')
        await expect(card(page)).toHaveAttribute('data-status', 'completed')
        const original = await card(page).locator('.ai-card__result').textContent()
        await expect(card(page).locator('.ai-card__picker')).toHaveText('Old custom name')
        await chooseSettingsDestination(settingsPage, 'actions')
        await choosePageSelect(actionPicker(settingsPage), { label: 'Old custom name' })
        await settingsPage.getByRole('textbox', { name: optionsMessages.en['action.name'], exact: true }).fill('Latest custom name')
        await save(settingsPage)
        await language(settingsPage, 'zh-CN')
        await expect(page.locator('limid-quick-ui')).toHaveAttribute('lang', 'zh-CN')
        await expect(card(page).locator('.ai-card__picker')).toHaveText('Latest custom name')
        expect(server.requests).toHaveLength(1)
        await page.bringToFront()
        const text = await page.locator('#second').inputValue()
        await chooseQuickControlSource(page, '#second', 0, text.length)
        await expect(card(page)).toHaveAttribute('data-status', 'completed')
        await expect(card(page).locator('.ai-card__picker')).toHaveText('Latest custom name')
        await card(page).getByRole('button', { name: quickMessages['zh-CN']['session.back'], exact: true }).click()
        await expect(card(page).locator('.ai-card__picker')).toHaveText('Old custom name')
        await expect(card(page).locator('.ai-card__result')).toHaveText(original ?? '')
        const rows = (await backend(settingsPage)).history.filter(item => item.actionId === custom.id)
        expect(rows.map(item => item.actionName).sort()).toEqual(['Latest custom name', 'Old custom name'])
        expect(server.requests).toHaveLength(2)
    })
})
