import type { Page, TestInfo } from '@playwright/test'
import { chooseBackupFile } from '../fixtures/page-controls'
import { chooseSettingsDestination } from '../fixtures/options-navigation'
import { expectAccessible } from '../fixtures/accessibility'
import { learningWordsFile } from '../fixtures/vocabulary-export-data'
import { storedVocabulary } from '../fixtures/vocabulary-consistency'
import { choosePageSelect, pageSelectOptions } from '../fixtures/page-controls'
import type { Settings } from '@limid/contracts'
import { test, expect } from '../fixtures/extension'

test.describe('first two page-control integrations', () => {
    test('Provider protocol changes use the existing dialect and URL rules without a request', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const page = await context.newPage()
        await page.goto('chrome-extension://' + extensionId + '/options.html')
        await page.getByRole('button', { name: 'Add provider', exact: true }).click()
        const protocol = page.getByRole('combobox', { name: 'Protocol', exact: true })
        expect(await pageSelectOptions(protocol)).toEqual(['OpenAI Chat Completions', 'OpenAI Responses', 'Anthropic Messages', 'Google Gemini'])
        await expect(page.getByRole('textbox', { name: 'Base URL' })).toHaveValue('https://api.openai.com/v1')
        await choosePageSelect(protocol, 'anthropic-messages')
        await expect(protocol).toHaveAttribute('data-value', 'anthropic-messages')
        await expect(page.getByRole('textbox', { name: 'Base URL' })).toHaveValue('https://api.anthropic.com')
        await expect(page.getByRole('textbox', { name: 'Model ID', exact: true })).toHaveAttribute('placeholder', 'e.g. claude-opus-5')
        await expect(page.getByText('Unsaved changes', { exact: true })).toBeVisible()
        expect(server.requests).toHaveLength(0)
    })

    test('Task model selection keeps its parent and Escape closes one layer at a time', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const page = await context.newPage()
        await page.goto('chrome-extension://' + extensionId + '/sidepanel.html')
        await page.evaluate(async () => {
            const stored = await chrome.storage.local.get('settings')
            const settings = stored.settings as Settings
            settings.providers[0]!.models.push({ id: 'v:第二个 model', generationPreferences: { reasoning: { mode: 'provider-default' } } })
            await chrome.storage.local.set({ settings })
        })
        const task = page.locator('.task-options-trigger')
        await task.click()
        const parent = page.getByRole('dialog', { name: 'Task options', exact: true })
        await expect(parent).toBeVisible()
        const model = parent.getByRole('combobox', { name: 'Model', exact: true })
        await choosePageSelect(model, 'v:第二个 model')
        await expect(parent).toBeVisible()
        await expect(model).toHaveAttribute('data-value', 'v:第二个 model')
        await model.focus()
        await page.keyboard.press('ArrowDown')
        const menu = page.getByRole('listbox')
        await expect(menu).toBeVisible()
        expect(await menu.evaluate(node => node.closest('.panel-popover') !== null)).toBe(true)
        await page.keyboard.press('Escape')
        await expect(menu).toBeHidden()
        await expect(parent).toBeVisible()
        await expect(model).toBeFocused()
        await page.keyboard.press('Escape')
        await expect(parent).toBeHidden()
        await expect(task).toBeFocused()
        expect(server.requests).toHaveLength(0)
    })
})

async function checkMenuBounds(page: Page, info: TestInfo, name: string): Promise<void> {
    const bounds = await page.getByRole('listbox').evaluate(node => ({ rect: (() => { const rect = node.getBoundingClientRect(); return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height } })(), width: document.documentElement.clientWidth, height: window.innerHeight }))
    expect(bounds.rect.left).toBeGreaterThanOrEqual(8); expect(bounds.rect.top).toBeGreaterThanOrEqual(8)
    expect(bounds.rect.right).toBeLessThanOrEqual(bounds.width - 8); expect(bounds.rect.bottom).toBeLessThanOrEqual(bounds.height - 8)
    await info.attach(name, { body: JSON.stringify(bounds), contentType: 'application/json' })
    await page.screenshot({ path: info.outputPath(name + '.png') })
}

test.describe('menu and file ownership', () => {
    test('legal empty values and Unicode provider/model keys survive the original Save path', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const page = await context.newPage()
        await page.goto('chrome-extension://' + extensionId + '/options.html')
        await page.evaluate(async () => {
            const { settings }: { settings: Settings } = await chrome.storage.local.get('settings')
            const provider = settings.providers[0]!
            settings.providers.push({ ...provider, id: 'v:提供方', name: 'Unicode provider', models: [{ id: 'v:模型𝒳', generationPreferences: { reasoning: { mode: 'provider-default' } } }], defaultModelId: 'v:模型𝒳' })
            settings.sites.overrides = [{ pattern: 'example.com', theme: 'dark', actionId: 'translate' }]
            settings.actions.find(action => action.id === 'summarize')!.overrides = [{ providerId: provider.id, modelId: provider.defaultModelId, generationPreferences: { reasoning: { mode: 'provider-default' } } }]
            settings.revision += 1
            await chrome.storage.local.set({ settings })
        })
        await chooseSettingsDestination(page, 'sites')
        const theme = page.getByRole('group', { name: 'example.com', exact: true }).getByRole('combobox', { name: 'Card theme', exact: true })
        await choosePageSelect(theme, '')
        await expect(theme).toHaveText('Inherit')
        await expect(theme).toHaveAttribute('data-value', '')
        await chooseSettingsDestination(page, 'actions')
        await choosePageSelect(page.getByRole('combobox', { name: 'Action', exact: true }), 'summarize')
        await choosePageSelect(page.getByRole('combobox', { name: 'Provider and model', exact: true }), JSON.stringify(['v:提供方', 'v:模型𝒳']))
        await page.getByRole('button', { name: 'Save changes', exact: true }).click()
        await expect(page.locator('.save-area button')).toBeDisabled()
        const saved = await page.evaluate(async () => (await chrome.storage.local.get('settings')).settings as Settings)
        expect(saved.sites.overrides).toEqual([{ pattern: 'example.com', actionId: 'translate' }])
        expect(saved.actions.find(action => action.id === 'summarize')!.overrides[0]).toEqual({ providerId: 'v:提供方', modelId: 'v:模型𝒳', generationPreferences: { reasoning: { mode: 'provider-default' } } })
        expect(server.requests).toHaveLength(0)
    })

    test('an inherited fieldset lock rejects a still-connected item before the observer closes it', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const page = await context.newPage()
        await page.goto('chrome-extension://' + extensionId + '/options.html')
        const before = await page.evaluate(async () => (await chrome.storage.local.get('settings')).settings)
        const protocol = page.getByRole('combobox', { name: 'Protocol', exact: true })
        await protocol.click()
        await expect(page.getByRole('listbox')).toBeVisible()
        await page.evaluate(() => {
            const item = document.querySelector<HTMLElement>('[role="option"][data-value="anthropic-messages"]')!
            document.querySelector<HTMLFieldSetElement>('.settings-editor')!.disabled = true
            item.click()
        })
        await expect(page.getByRole('listbox')).toBeHidden()
        await expect(protocol).toHaveAttribute('data-value', 'openai-chat')
        await expect(protocol).toBeDisabled()
        await expect(page.locator('.save-area button')).toBeDisabled()
        expect(await page.evaluate(async () => (await chrome.storage.local.get('settings')).settings)).toEqual(before)
        expect(server.requests).toHaveLength(0)
    })

    test('a new Provider owner closes the old menu without a callback or focus theft', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const page = await context.newPage()
        await page.goto('chrome-extension://' + extensionId + '/options.html')
        await page.getByRole('combobox', { name: 'Protocol', exact: true }).click()
        const old = await page.getByRole('option', { name: 'Anthropic Messages', exact: true }).elementHandle()
        const replacement = await page.evaluate(async () => {
            const { settings }: { settings: Settings } = await chrome.storage.local.get('settings')
            const provider = settings.providers[0]!
            settings.providers = [{ ...provider, id: 'new-owner', name: 'New owner' }]
            settings.defaultProviderId = 'new-owner'; settings.revision += 1
            await chrome.storage.local.set({ settings })
            return settings
        })
        await expect(page.getByRole('listbox')).toBeHidden()
        await expect(page.getByRole('combobox', { name: 'Provider', exact: true })).toHaveAttribute('data-value', 'new-owner')
        const name = page.getByRole('textbox', { name: 'Provider name', exact: true })
        await name.focus()
        await old.evaluate(node => { if (node instanceof HTMLElement) node.click() })
        await expect(name).toBeFocused()
        await expect(page.getByRole('combobox', { name: 'Protocol', exact: true })).toHaveAttribute('data-value', 'openai-chat')
        await expect(page.locator('.save-area button')).toBeDisabled()
        expect(await page.evaluate(async () => (await chrome.storage.local.get('settings')).settings)).toEqual(replacement)
        expect(server.requests).toHaveLength(0)
    })

    test('language menus support prefix, Home/End and actual first/last scrolling', async ({ configureProvider, context, extensionId, server }, info) => {
        await configureProvider({ apiKey: 'sk-ok', language: 'en', fontSize: 'large' })
        const page = await context.newPage(); await page.setViewportSize({ width: 321, height: 568 })
        await page.goto('chrome-extension://' + extensionId + '/sidepanel.html')
        await page.locator('.workbench').evaluate(node => { (node as HTMLElement).style.width = '320.5px' })
        const from = page.getByRole('combobox', { name: 'From', exact: true })
        await from.focus(); await page.keyboard.press('ArrowDown')
        const menu = page.getByRole('listbox')
        await expect(menu).toBeVisible()
        await expect(menu.locator('[role="option"][data-value="auto"]')).toBeFocused()
        await page.keyboard.press('End')
        const last = menu.getByRole('option').last()
        await expect(last).toBeFocused()
        await expect(last).toBeInViewport()
        await checkMenuBounds(page, info, 'language-last')
        await page.keyboard.press('Home')
        await expect(menu.locator('[role="option"][data-value="auto"]')).toBeFocused()
        await page.keyboard.type('Japanese')
        const japanese = menu.getByRole('option', { name: 'Japanese', exact: true })
        await expect(japanese).toBeFocused()
        await page.keyboard.press('Enter')
        await expect(menu).toBeHidden(); await expect(from).toHaveAttribute('data-value', 'ja'); await expect(from).toBeFocused()
        expect(server.requests).toHaveLength(0)
    })

    test('native file cancellation, identical reselect and a failed file preserve confirmation rules', async ({ configureProvider, context, extensionId, serviceWorker, server }, info) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const page = await context.newPage(); await page.setViewportSize({ width: 320, height: 760 })
        await page.goto('chrome-extension://' + extensionId + '/options.html')
        await chooseSettingsDestination(page, 'data')
        const input = page.locator('[data-backup-segment="import"] input[type="file"]')
        const summary = page.locator('[data-backup-summary]')
        const file = { name: 'v:备份 同文件.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(learningWordsFile())) }
        const before = await storedVocabulary(serviceWorker)
        await chooseBackupFile(input, file)
        await expect(summary).toBeVisible()
        await expect(page.locator('.file-picker-name')).toHaveAttribute('title', file.name)
        await summary.getByRole('button', { name: 'Import', exact: true }).click()
        await chooseBackupFile(input, [])
        await expect(summary.getByRole('button', { name: 'Import now', exact: true })).toBeVisible()
        await expect(page.locator('.file-picker-name')).toHaveAttribute('title', file.name)
        await chooseBackupFile(input, file)
        await expect(summary.getByRole('button', { name: 'Import', exact: true })).toBeVisible()
        await expect(summary.getByRole('button', { name: 'Import now', exact: true })).toHaveCount(0)
        await chooseBackupFile(input, { name: 'broken.json', mimeType: 'application/json', buffer: Buffer.from('broken json') })
        await expect(summary).toHaveCount(0)
        await expect(page.locator('[data-backup-segment="import"]').getByRole('alert')).toBeVisible()
        await expect(page.locator('.file-picker-name')).toHaveCount(0)
        await expect(page.getByRole('button', { name: 'Choose another file', exact: true })).toBeVisible()
        expect(await storedVocabulary(serviceWorker)).toEqual(before)
        await chooseBackupFile(input, file)
        await expect(summary).toBeVisible()
        await expectAccessible(page, info, { surface: 'options', locale: 'en', theme: 'light', state: 'test-file-selected' })
        await summary.getByRole('button', { name: 'Import', exact: true }).click()
        await summary.getByRole('button', { name: 'Import now', exact: true }).click()
        await expect(page.locator('[data-backup-results]')).toBeVisible()
        expect(await storedVocabulary(serviceWorker)).toHaveLength(before.length + learningWordsFile().vocabulary!.length)
        expect(server.requests).toHaveLength(0)
    })

    test('a started native file read can finish outside Data without stealing focus or importing', async ({ configureProvider, context, extensionId, serviceWorker, server }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const page = await context.newPage(); await page.setViewportSize({ width: 320, height: 760 })
        await page.goto('chrome-extension://' + extensionId + '/options.html')
        await chooseSettingsDestination(page, 'data')
        await page.evaluate(() => {
            let release!: () => void
            const pending = new Promise<void>(resolve => { release = resolve })
            Object.defineProperty(File.prototype, 'text', { configurable: true, value: function (this: File) {
                return pending.then(() => Blob.prototype.text.call(this))
            } })
            const state = window as typeof window & { __limidE2EBackupRead?: { release: () => void; restore: () => void } }
            state.__limidE2EBackupRead = { release, restore: () => { Reflect.deleteProperty(File.prototype, 'text') } }
        })
        await chooseBackupFile(page.locator('[data-backup-segment="import"] input[type="file"]'), {
            name: 'held-native-read.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(learningWordsFile())),
        })
        await expect(page.locator('.file-picker')).toHaveAttribute('aria-busy', 'true')
        await expect(page.getByRole('button', { name: 'Reading backup…', exact: true })).toBeDisabled()
        await chooseSettingsDestination(page, 'privacy')
        const picker = page.getByRole('combobox', { name: 'Settings section', exact: true })
        await picker.focus()
        await page.evaluate(() => {
            const state = window as typeof window & { __limidE2EBackupRead?: { release: () => void; restore: () => void } }
            state.__limidE2EBackupRead!.restore(); state.__limidE2EBackupRead!.release()
        })
        await expect(page.locator('.file-picker')).toHaveAttribute('aria-busy', 'false')
        await expect(picker).toBeFocused()
        await chooseSettingsDestination(page, 'data')
        await expect(page.locator('[data-backup-summary]')).toBeVisible()
        await expect(page.locator('.file-picker-name')).toHaveAttribute('title', 'held-native-read.json')
        await expect(page.getByRole('button', { name: 'Import now', exact: true })).toHaveCount(0)
        expect(await storedVocabulary(serviceWorker)).toHaveLength(0)
        expect(server.requests).toHaveLength(0)
    })
})
