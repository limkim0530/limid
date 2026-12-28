import { choosePageSelect, pageSelectOptions } from '../fixtures/page-controls'
import type { Settings, WorkbenchSession } from '@limid/contracts'
import { restoreSavedRecord, showRecordDetails } from '../fixtures/panel-records'
import type { BrowserContext, Page } from '@playwright/test'
import { card, expect, selectElementText, stopExtensionWorker, test, trigger, retryTranslation, openTaskOptions, openResultOptions } from '../fixtures/extension'

async function workspace(context: BrowserContext, extensionId: string, name = 'Original'): Promise<Page> {
    const page = await context.newPage()
    await page.goto(`chrome-extension://${extensionId}/sidepanel.html`)
    await expect(page.getByRole('textbox', { name })).toBeVisible()
    return page
}

const source = (page: Page) => page.getByRole('textbox', { name: 'Original' })
const back = (page: Page) => page.getByRole('button', { name: 'Back', exact: true })
const forward = (page: Page) => page.getByRole('button', { name: 'Forward', exact: true })
async function translate(page: Page, text: string): Promise<string> {
    await source(page).fill(text)
    await page.getByRole('button', { name: 'Translate', exact: true }).click()
    await expect(page.locator('main')).toHaveAttribute('data-status', 'completed')
    await expect(page.locator('.translation-result .ai-markdown')).toBeVisible()
    return await page.locator('.translation-result').textContent() ?? ''
}
async function savedSession(page: Page): Promise<WorkbenchSession | undefined> {
    return page.evaluate(async () => {
        const current = await chrome.windows.getCurrent()
        const key = `workbench.window.${current.id}`
        return (await chrome.storage.session.get(key))[key] as WorkbenchSession | undefined
    })
}

test.describe('workbench session', () => {
    test('buttons and local shortcuts restore matching A/B results without repeating requests', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-session' })
        const page = await workspace(context, extensionId)
        const resultA = await translate(page, 'First task A.')
        const resultB = await translate(page, 'Second task B.')
        expect(resultA).not.toBe(resultB)
        await back(page).click()
        await expect(source(page)).toHaveValue('First task A.')
        await expect(page.locator('.translation-result')).toHaveText(resultA)
        await expect(page.locator('.workbench-navigation')).toBeFocused()
        await forward(page).click()
        await expect(source(page)).toHaveValue('Second task B.')
        await expect(page.locator('.translation-result')).toHaveText(resultB)
        await page.keyboard.press('Control+[')
        await expect(source(page)).toHaveValue('First task A.')
        await page.keyboard.press('Control+]')
        await expect(source(page)).toHaveValue('Second task B.')
        await source(page).focus()
        await page.keyboard.press('Control+[')
        await expect(source(page)).toHaveValue('Second task B.')
        expect(server.requests).toHaveLength(2)
        await page.getByRole('button', { name: 'History', exact: true }).click()
        await expect(page.locator('.history-item')).toHaveCount(2)
    })

    test('a model change creates a task and editing after back discards the forward branch', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-session' })
        const page = await workspace(context, extensionId)
        await page.evaluate(async () => {
            const settings = (await chrome.storage.local.get('settings')).settings as Settings
            settings.providers[0]!.models.push({ id: 'other-model', generationPreferences: { reasoning: { mode: 'provider-default' } } })
            settings.revision += 1
            await chrome.storage.local.set({ settings })
        })
        await openTaskOptions(page)
        expect(await pageSelectOptions(page.getByLabel('Model', { exact: true }))).toHaveLength(2)
        const originalResult = await translate(page, 'Same source, different model.')
        await openTaskOptions(page); await choosePageSelect(page.getByLabel('Model', { exact: true }), 'other-model')
        await page.getByRole('button', { name: 'Translate', exact: true }).click()
        await expect(page.locator('main')).toHaveAttribute('data-status', 'completed')
        expect((server.requests[1]?.body as { model: string }).model).toBe('other-model')
        await back(page).click()
        await expect(page.getByLabel('Model', { exact: true })).toHaveAttribute("data-value", 'gpt-4o-mini')
        await source(page).fill('Branch C.')
        await expect(forward(page)).toBeDisabled()
        await expect(page.locator('.translation-result')).toHaveText(originalResult)
        await page.getByRole('button', { name: 'Translate', exact: true }).click()
        await expect(page.locator('main')).toHaveAttribute('data-status', 'completed')
        expect(server.requests).toHaveLength(3)
    })

    test('navigating and clearing a slow stream aborts it and restores partial output only on explicit retry', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const page = await workspace(context, extensionId)
        await choosePageSelect(page.getByLabel('From', { exact: true }), 'en')
        await choosePageSelect(page.getByLabel('To', { exact: true }), 'ja')
        await translate(page, 'Completed A.')
        await expect(page.locator('.comparison-toggle')).toHaveCount(0)
        await source(page).fill('Streaming B.')
        server.holdNextStream()
        await page.getByRole('button', { name: 'Translate', exact: true }).click()
        await expect(page.locator('.translation-result')).toContainText('敏捷')
        await expect(source(page)).toHaveValue('Streaming B.')
        await back(page).click()
        await expect.poll(() => server.requests[1]?.aborted).toBe(true)
        await forward(page).click()
        await expect(page.locator('main')).toHaveAttribute('data-status', 'cancelled')
        await expect(page.locator('.translation-result')).toContainText('敏捷')
        expect(server.requests).toHaveLength(2)
        server.holdNextStream()
        await retryTranslation(page)
        await expect(page.locator('.translation-result')).toContainText('敏捷')
        await page.getByRole('button', { name: 'Clear input', exact: true }).click()
        await expect.poll(() => server.requests[2]?.aborted).toBe(true)
        await expect(source(page)).toHaveValue('')
        await expect(source(page)).toBeFocused()
        await expect(page.getByLabel('From', { exact: true })).toHaveAttribute("data-value", 'en')
        await expect(page.getByLabel('To', { exact: true })).toHaveAttribute("data-value", 'ja')
        await expect(page.getByLabel('Model', { exact: true })).toHaveAttribute("data-value", 'gpt-4o-mini')
        await back(page).click()
        await expect(source(page)).toHaveValue('Streaming B.')
        await expect(source(page)).toHaveValue('Streaming B.')
        await expect(page.locator('main')).toHaveAttribute('data-status', 'cancelled')
        expect(server.requests).toHaveLength(3)
    })

    test('restores deleted selections using current defaults while retaining the original result and actual parameters', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-session' })
        const page = await workspace(context, extensionId)
        await openTaskOptions(page); await choosePageSelect(page.getByLabel('Action', { exact: true }), 'polish')
        await source(page).fill('Original from the old model.')
        await page.getByRole('button', { name: 'Run action', exact: true }).click()
        await expect(page.locator('main')).toHaveAttribute('data-status', 'completed')
        await expect(page.locator('.translation-result .ai-markdown')).toBeVisible()
        const output = await page.locator('.translation-result').textContent() ?? ''
        await source(page).fill('Keep this new draft.')
        await page.evaluate(async () => {
            const settings = (await chrome.storage.local.get('settings')).settings as Settings
            settings.providers = [{ ...settings.providers[0]!, id: 'new-provider', name: 'New provider', defaultModelId: 'new-model', models: [{ id: 'new-model', generationPreferences: { reasoning: { mode: 'provider-default' } } }] }]
            settings.defaultProviderId = 'new-provider'
            settings.actions = settings.actions.filter((action) => action.id !== 'polish')
            settings.revision += 1
            await chrome.storage.local.set({ settings })
        })
        await expect(page.getByLabel('Provider', { exact: true })).toHaveAttribute("data-value", 'new-provider')
        await back(page).click()
        await expect(source(page)).toHaveValue('Original from the old model.')
        await expect(page.getByLabel('Provider', { exact: true })).toHaveAttribute("data-value", 'new-provider')
        await expect(page.getByLabel('Model', { exact: true })).toHaveAttribute("data-value", 'new-model')
        await expect(page.getByLabel('Action', { exact: true })).toHaveAttribute("data-value", 'translate')
        await expect(page.locator('.translation-result')).toHaveText(output)
        await openResultOptions(page)
        await expect(page.locator('.effective-preferences')).toContainText('gpt-4o-mini')
        expect(server.requests).toHaveLength(1)
        await retryTranslation(page)
        await expect(page.locator('main')).toHaveAttribute('data-status', 'completed')
        expect((server.requests[1]?.body as { model: string }).model).toBe('new-model')
    })

    test('a failed partial result retains its original and error in the session, reopening uses a safe failure hint', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-cut' })
        let page = await workspace(context, extensionId)
        await source(page).fill('Original with a failed request.')
        await page.getByRole('button', { name: 'Translate', exact: true }).click()
        await expect(page.locator('main')).toHaveAttribute('data-status', 'failed')
        await expect(page.locator('.comparison-toggle')).toHaveCount(0)
        await expect(source(page)).toHaveValue('Original with a failed request.')
        await source(page).fill('A new idle draft.')
        await back(page).click()
        await expect(page.locator('[data-code="STREAM_INTERRUPTED"]')).toBeVisible()
        await expect(page.locator('.translation-result')).toHaveText('敏捷')
        await expect.poll(async () => (await savedSession(page))?.draft?.status).toBe('failed')
        await page.close()
        page = await workspace(context, extensionId)
        await expect(page.locator('main')).toHaveAttribute('data-status', 'failed')
        await expect(page.getByText('The previous task failed. Retry when you are ready.', { exact: true })).toBeVisible()
        expect(server.requests).toHaveLength(1)
    })

    test('direct handoff, Clear and navigation preserve received and existing drafts without requests', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-session' })
        const page = await workspace(context, extensionId)
        await source(page).fill('My current draft.')
        await page.evaluate(async () => {
            const current = await chrome.windows.getCurrent(), key = `workbench.window.${current.id}`
            const session = (await chrome.storage.session.get(key))[key] as WorkbenchSession | undefined
            await chrome.storage.session.set({ [key]: { ...session, schemaVersion: 2, pending: { id: 'test-pending', createdAt: Date.now(), snapshot: { outputRenderingFormat: 'inherit', text: 'Received original.', sourceLanguage: 'en', targetLanguage: 'ja', providerId: 'e2e', modelId: 'gpt-4o-mini', actionId: 'translate', result: 'Received partial.', status: 'cancelled', resultTruncated: true } } } })
        })
        await expect(source(page)).toHaveValue('Received original.')
        await expect(page.locator('.truncated-hint')).toBeVisible()
        await expect.poll(async () => (await savedSession(page))?.pending).toBeUndefined()
        await expect(page.locator('.handoff')).toHaveCount(0)
        await back(page).click(); await expect(source(page)).toHaveValue('My current draft.')
        await forward(page).click(); await expect(page.locator('.translation-result')).toHaveText('Received partial.')
        await page.getByRole('button', { name: 'Clear input', exact: true }).click()
        await expect(source(page)).toHaveValue('')
        await back(page).click(); await expect(source(page)).toHaveValue('Received original.')
        expect(server.requests).toHaveLength(0)
    })

    for (const origin of ['History', 'Vocabulary'] as const) {
        test(`${origin} opens directly and restores into the session without requests or reviews`, async ({ configureProvider, context, extensionId, server }) => {
            await configureProvider({ apiKey: 'sk-word' })
            const page = await workspace(context, extensionId)
            const output = await translate(page, 'serendipity')
            const save = page.locator('.result-actions').getByRole('button', { name: 'Save word', exact: true })
            await expect(save).toBeEnabled()
            await save.click()
            await expect(page.locator('.result-actions').getByRole('button', { name: 'Saved', exact: true })).toBeVisible()
            await source(page).fill('An unfinished local draft.')
            await page.getByRole('button', { name: origin, exact: true }).click()
            await restoreSavedRecord(page.locator(origin === 'History' ? '.history-item' : '.vocabulary-item'))
            await expect(page.locator('.record-restore')).toHaveCount(0)
            await expect(source(page)).toHaveValue('serendipity')
            await expect(page.locator('.translation-result')).toHaveText(output)
            await back(page).click()
            await expect(source(page)).toHaveValue('An unfinished local draft.')
            await forward(page).click()
            await expect(source(page)).toHaveValue('serendipity')
            expect(server.requests).toHaveLength(1)
            await page.getByRole('button', { name: 'Vocabulary', exact: true }).click()
            await expect(await showRecordDetails(page.locator('.vocabulary-item'))).toContainText('Not reviewed yet')
        })
    }

    test('truncation survives Quick UI handoff, reopening and history; legacy snapshots use a neutral status', async ({ configureProvider, openFixturePage, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-limit' })
        const fixture = await openFixturePage()
        await selectElementText(fixture, '#para')
        await trigger(fixture).click()
        await expect(card(fixture)).toHaveAttribute('data-status', 'completed')
        await card(fixture).getByRole('button', { name: 'Open in side panel', exact: true }).click()
        // Chrome's native panel consumes the handoff. Observe its saved draft from a page that does not write
        // workspace drafts, then open the recovery page; a second empty panel could otherwise overwrite it on pagehide.
        const storagePage = await context.newPage()
        await storagePage.goto(`chrome-extension://${extensionId}/options.html`)
        await expect.poll(async () => (await savedSession(storagePage))?.draft?.resultTruncated).toBe(true)
        let page = await workspace(context, extensionId)
        await expect(page.locator('.truncated-hint')).toBeVisible()
        await page.close()
        page = await workspace(context, extensionId)
        await expect(page.locator('.truncated-hint')).toBeVisible()
        await expect(back(page)).toBeDisabled()
        await expect(forward(page)).toBeDisabled()
        await page.getByRole('button', { name: 'Clear input', exact: true }).click()
        await page.getByRole('button', { name: 'History', exact: true }).click()
        await restoreSavedRecord(page.locator('.history-item'))
        await expect(page.locator('.truncated-hint')).toBeVisible()
        await expect.poll(async () => (await savedSession(page))?.draft?.resultTruncated).toBe(true)
        await page.close()
        await storagePage.evaluate(async () => {
            const current = await chrome.windows.getCurrent()
            const key = `workbench.window.${current.id}`
            const session = (await chrome.storage.session.get(key))[key] as WorkbenchSession
            delete session.draft!.resultTruncated
            await chrome.storage.session.set({ [key]: session })
        })
        await storagePage.close()
        page = await workspace(context, extensionId)
        await expect(page.locator('.result-panel').getByText('Result restored', { exact: true })).toBeVisible()
        await expect(page.locator('.truncated-hint')).toHaveCount(0)
        expect(server.requests).toHaveLength(1)
    })

    test('the open panel retains navigation after an actual worker stop, reopening restores only its current draft', async ({ configureProvider, context, extensionId, serviceWorker, server }) => {
        await configureProvider({ apiKey: 'sk-session' })
        let page = await workspace(context, extensionId)
        const first = await translate(page, 'Task before worker stop A.')
        await translate(page, 'Task before worker stop B.')
        await expect.poll(async () => (await savedSession(page))?.draft?.text).toBe('Task before worker stop B.')
        await stopExtensionWorker(context, serviceWorker, page)
        await back(page).click()
        await expect(source(page)).toHaveValue('Task before worker stop A.')
        await expect(page.locator('.translation-result')).toHaveText(first)
        await expect.poll(async () => (await savedSession(page))?.draft?.text).toBe('Task before worker stop A.')
        await page.close()
        page = await workspace(context, extensionId)
        await expect(source(page)).toHaveValue('Task before worker stop A.')
        await expect(back(page)).toBeDisabled()
        await expect(forward(page)).toBeDisabled()
        expect(server.requests).toHaveLength(2)
    })

    for (const appearance of [{ language: 'en', fontSize: 'default', density: 'comfortable', accentColor: null, theme: 'light' }, { language: 'zh-CN', fontSize: 'default', density: 'comfortable', accentColor: null, theme: 'dark' }] as const) {
        for (const width of [320, 1024]) {
            test(`editor and result remain readable without comparison in ${appearance.language} ${appearance.theme} at ${width}px`, async ({ configureProvider, context, extensionId, server }, testInfo) => {
                await configureProvider({ apiKey: 'sk-rich', ...appearance })
                const chinese = appearance.language === 'zh-CN'
                const page = await workspace(context, extensionId, chinese ? '原文' : 'Original')
                await page.setViewportSize({ width, height: 900 })
                const input = page.getByRole('textbox', { name: chinese ? '原文' : 'Original' })
                const original = `<script>literal original</script>\nhttps://example.test/${'long'.repeat(90)}\n${'A paragraph with line breaks.\n'.repeat(12)}`
                await input.fill(original)
                await page.getByRole('button', { name: chinese ? '翻译' : 'Translate', exact: true }).click()
                await expect(page.locator('main')).toHaveAttribute('data-status', 'completed')
                await expect(page.locator('.translation-result math')).toHaveCount(4)
                await expect(page.locator('.translation-result .hljs-keyword').first()).toBeVisible()
                await expect(page.locator('.comparison-original')).toHaveCount(0)
                await expect(input).toHaveValue(original)
                expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)
                await page.screenshot({ path: testInfo.outputPath('result.png'), fullPage: true })
                expect(server.requests).toHaveLength(1)
                const longOriginal = 'Long original paragraph.\n'.repeat(100)
                await input.fill(longOriginal)
                await expect(page.locator('.result-panel')).toContainText(chinese ? '上次' : 'previous')
                await expect(page.locator('.translation-result math')).toHaveCount(4)
                expect(server.requests).toHaveLength(1)
                await page.getByRole('button', { name: chinese ? '翻译' : 'Translate', exact: true }).click()
                await expect(page.locator('main')).toHaveAttribute('data-status', 'completed')
                await expect(input).toHaveValue(longOriginal)
                expect(server.requests).toHaveLength(2)
            })
        }
    }
})
