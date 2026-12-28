import { chooseBackupFile, choosePageSelect, pageSelectOptions } from '../fixtures/page-controls'
import { openGeneralGroup } from '../fixtures/options-navigation'
import { restoreSavedRecord } from '../fixtures/panel-records'
import { readFile } from 'node:fs/promises'
import type { HistoryItemV1, Settings, VocabularyItemV1, WorkbenchSession } from '@limid/contracts'
import type { BrowserContext, Page } from '@playwright/test'
import { card, expect, selectElementText, test, trigger, retryTranslation, openTaskOptions } from '../fixtures/extension'
import { holdGenerationReads, releaseGenerationRead } from '../fixtures/vocabulary-generation'

async function panel(context: BrowserContext, extensionId: string) {
    const page = await context.newPage()
    await page.goto(`chrome-extension://${extensionId}/sidepanel.html`)
    await expect(page.getByRole('textbox', { name: 'Original', exact: true })).toBeVisible()
    return page
}
async function savedWords(page: Page): Promise<VocabularyItemV1[]> {
    return page.evaluate(async () => {
        const response: { type: string; payload: { items: VocabularyItemV1[] } } = await chrome.runtime.sendMessage({ version: 1, type: 'vocabulary.list', payload: { limit: 100 } })
        if (response.type !== 'vocabulary.page') throw new Error('Vocabulary read failed')
        return response.payload.items
    })
}
async function seed(page: Page, count = 12) {
    await page.evaluate(async count => {
        for (let i = 0; i < count; i += 1) await chrome.runtime.sendMessage({ version: 1, type: 'vocabulary.collect', payload: { term: `term ${i}`, description: `Saved explanation ${i}`, sourceLanguage: 'en', targetLanguage: 'ja' } })
        const response: { payload: { items: { id: string; term: string }[] } } = await chrome.runtime.sendMessage({ version: 1, type: 'vocabulary.list', payload: { limit: 100 } })
        for (const [term, times] of [['term 0', 3], ['term 1', 2], ['term 2', 2]] as const) {
            const word = response.payload.items.find(item => item.term === term)
            if (word) for (let i = 0; i < times; i += 1) await chrome.runtime.sendMessage({ version: 1, type: 'vocabulary.review', id: word.id })
        }
    }, count)
}
async function preview(page: Page) {
    await page.getByRole('button', { name: 'Vocabulary', exact: true }).click()
    await page.getByRole('button', { name: 'Write with vocabulary', exact: true }).click()
    await expect(page.locator('.vocabulary-generation')).toHaveAttribute('aria-busy', 'false')
}
const generated = (page: Page) => page.locator('main[data-status="completed"][data-view="workspace"]')
async function generate(page: Page) {
    await page.getByRole('button', { name: 'Generate', exact: true }).click()
    await expect(page.locator('.generation-confirmation')).toHaveCount(0)
}
async function session(page: Page): Promise<WorkbenchSession | undefined> {
    return page.evaluate(async () => { const window = await chrome.windows.getCurrent(); const key = `workbench.window.${window.id}`; return (await chrome.storage.session.get(key))[key] as WorkbenchSession | undefined })
}
async function history(page: Page): Promise<HistoryItemV1[]> {
    return page.evaluate(async () => { const response: { payload: { items: HistoryItemV1[] } } = await chrome.runtime.sendMessage({ version: 1, type: 'history.list', payload: { limit: 100 } }); return response.payload.items })
}

test.describe('vocabulary writing', () => {
    for (const actionId of ['big-bang', 'make-sentences'] as const) {
        test(`runs the generic Quick site action ${actionId} through the real Worker with one term and no word write`, async ({ configureProvider, context, extensionId, openFixturePage, server }) => {
            await configureProvider({ apiKey: 'sk-generation', language: 'en' })
            const options = await context.newPage(); await options.goto(`chrome-extension://${extensionId}/options.html`)
            await options.evaluate(async actionId => {
                const { settings }: { settings: Settings } = await chrome.storage.local.get('settings')
                settings.sites.overrides = [{ pattern: '127.0.0.1', actionId, sourceLanguage: 'en', targetLanguage: 'en' }]
                settings.revision += 1; await chrome.storage.local.set({ settings })
            }, actionId)
            const page = await openFixturePage('basic')
            await selectElementText(page, '#para'); await trigger(page).click()
            await expect(card(page).locator('.ai-card__text')).toBeVisible()
            await expect.poll(() => server.requests.at(-1)?.completed).toBe(true)
            expect(server.requests).toHaveLength(1)
            const request = server.requests[0]!.body as { messages: { role: string; content: string }[] }
            expect(request.messages.map(message => message.role)).toEqual(['system', 'user'])
            expect(JSON.parse(request.messages[1]!.content)).toEqual({ terms: ['The quick brown fox jumps over the lazy dog.'] })
            const inspector = await panel(context, extensionId)
            expect(await savedWords(inspector)).toEqual([])
        })
    }
    for (const actionId of ['big-bang', 'make-sentences'] as const) {
        test(`selects the whole-store top ten, keeps the original and restores ${actionId} from navigation, window and History without requests`, async ({ configureProvider, context, extensionId, server }) => {
            await configureProvider({ apiKey: 'sk-generation', language: 'en', theme: 'light' })
            const page = await panel(context, extensionId)
            await page.getByRole('textbox', { name: 'Original' }).fill('This original task remains available after writing.')
            await page.getByRole('button', { name: 'Translate', exact: true }).click()
            await expect(generated(page)).toBeVisible()
            await expect(page.locator('.translation-result .ai-markdown')).toBeVisible()
            const original = await page.locator('.translation-result').textContent() ?? ''
            await seed(page)
            const before = await savedWords(page)
            const ranked = [...before].sort((a, b) => b.reviewCount - a.reviewCount || b.updatedAt - a.updatedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).slice(0, 10)
            await preview(page)
            await expect(page.locator('.generation-term')).toHaveText(ranked.map(item => item.term))
            await expect(page.locator('.review-entry')).toBeDisabled(); await expect(page.locator('.review-entry')).toBeHidden()
            await page.locator(`.generation-fields input[type="radio"][value="${actionId}"]`).check()
            await choosePageSelect(page.getByRole('combobox', { name: 'Writing language' }), 'en')
            const requestsBefore = server.requests.length
            expect(server.requests).toHaveLength(requestsBefore)
            await generate(page)
            await expect(generated(page)).toBeVisible()
            await expect.poll(() => server.requests.at(-1)?.completed).toBe(true)
            expect(server.requests).toHaveLength(requestsBefore + 1)
            const request = server.requests.at(-1)!.body as { messages: { role: string; content: string }[] }
            expect(request.messages.map(message => message.role)).toEqual(['system', 'user'])
            expect(JSON.parse(request.messages[1]!.content)).toEqual({ terms: ranked.map(item => item.term) })
            expect(request.messages[0]!.content).toContain(actionId === 'big-bang' ? '120-160 words' : 'one example sentence for each')
            expect(JSON.stringify(request)).not.toContain('Saved explanation')
            await expect(page.locator('.translation-result .ai-markdown')).toBeVisible()
            const result = await page.locator('.translation-result').textContent() ?? ''
            expect(result).toContain(ranked[0]!.term)
            expect(await savedWords(page)).toEqual(before)
            await page.getByRole('button', { name: 'Back', exact: true }).click()
            await expect(page.locator('.translation-result')).toHaveText(original)
            await page.getByRole('button', { name: 'Forward', exact: true }).click()
            await expect(page.locator('.translation-result')).toHaveText(result)
            expect(server.requests).toHaveLength(requestsBefore + 1)
            await expect.poll(async () => (await session(page))?.draft?.actionId).toBe(actionId)
            const saved = (await session(page))!.draft!
            await page.close()
            const reopened = await panel(context, extensionId)
            await expect(reopened.getByRole('textbox', { name: 'Original' })).toHaveValue(saved.text)
            await openTaskOptions(reopened); await expect(reopened.getByRole('combobox', { name: 'Action', exact: true })).toHaveAttribute("data-value", actionId)
            await expect(reopened.locator('.translation-result')).toHaveText(result)
            expect(server.requests).toHaveLength(requestsBefore + 1)
            await reopened.getByRole('button', { name: 'History', exact: true }).click()
            await restoreSavedRecord(reopened.locator('.history-item').first())
            await openTaskOptions(reopened); await expect(reopened.getByRole('combobox', { name: 'Action', exact: true })).toHaveAttribute("data-value", actionId)
            await expect(reopened.locator('.translation-result')).toHaveText(result)
            expect(server.requests).toHaveLength(requestsBefore + 1)
            expect(await savedWords(reopened)).toEqual(before)
        })
    }
    test('shows the empty and zero-selection states without a Provider request', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-generation', language: 'en' })
        const page = await panel(context, extensionId)
        await preview(page)
        await expect(page.locator('.vocabulary-generation')).toContainText('Save some words or phrases')
        await expect(page.getByRole('button', { name: 'Generate', exact: true })).toBeDisabled()
        await page.getByRole('button', { name: 'Close preview', exact: true }).click()
        await seed(page, 3); await page.getByRole('button', { name: 'Write with vocabulary', exact: true }).click()
        await expect(page.locator('.generation-word')).toHaveCount(3)
        for (const checkbox of await page.locator('.generation-word input').all()) await checkbox.uncheck()
        await expect(page.locator('.vocabulary-generation')).toContainText('Choose at least one term')
        await expect(page.getByRole('button', { name: 'Generate', exact: true })).toBeDisabled()
        expect(server.requests).toHaveLength(0)
    })
    test('offers a preview without a provider and rejects Options read access at the real sender boundary', async ({ clearSettings, context, extensionId, server }) => {
        await clearSettings()
        const page = await panel(context, extensionId); await seed(page, 1); await preview(page)
        await expect(page.locator('.vocabulary-generation')).toContainText('Choose a provider and model')
        await expect(page.getByRole('button', { name: 'Generate', exact: true })).toBeDisabled()
        const options = await context.newPage(); await options.goto(`chrome-extension://${extensionId}/options.html`)
        const reply: unknown = await options.evaluate(async () => { const reply: unknown = await chrome.runtime.sendMessage({ version: 1, type: 'vocabulary.generation.words' }).catch(() => undefined); return reply })
        expect(reply).toBeUndefined()
        expect(server.requests).toHaveLength(0)
    })
    test('keeps a deleted visible term and chosen language until explicit refresh, and never recreates it during generation', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-generation', language: 'en' })
        const page = await panel(context, extensionId); await seed(page, 3); await preview(page)
        const before = await savedWords(page)
        const selected = await page.locator('.generation-term').allTextContents()
        await choosePageSelect(page.getByRole('combobox', { name: 'Writing language' }), 'fr')
        const options = await context.newPage(); await options.goto(`chrome-extension://${extensionId}/options.html`)
        await options.evaluate(async id => { await chrome.runtime.sendMessage({ version: 1, type: 'vocabulary.forget', id }) }, before[0]!.id)
        await expect(page.locator('.vocabulary-generation')).toContainText('Vocabulary changed. Your selection is kept')
        await expect(page.locator('.generation-term')).toHaveText(selected)
        await expect(page.getByRole('combobox', { name: 'Writing language' })).toHaveAttribute("data-value", 'fr')
        const afterDelete = await savedWords(page)
        await generate(page); await expect(generated(page)).toBeVisible()
        expect(await savedWords(page)).toEqual(afterDelete)
        expect(server.requests).toHaveLength(1)
        expect((server.requests[0]!.body as { messages: { content: string }[] }).messages[1]!.content).toBe(JSON.stringify({ terms: selected }))
    })
    test('stops a stream, restores the original and stopped fragment, then retries once with unchanged word rows', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-generation', language: 'en' })
        const page = await panel(context, extensionId)
        await page.getByRole('textbox', { name: 'Original' }).fill('Preserved idle parent.')
        await seed(page, 3); const before = await savedWords(page); await preview(page); server.holdNextStream(); await generate(page)
        await expect(page.locator('main')).toHaveAttribute('data-status', 'streaming')
        await expect(page.locator('.translation-result')).not.toHaveText('')
        await page.getByRole('button', { name: 'Stop', exact: true }).click()
        await expect(page.locator('main')).toHaveAttribute('data-status', 'cancelled')
        const fragment = await page.locator('.translation-result').innerText()
        await expect.poll(() => server.requests[0]?.aborted).toBe(true)
        expect(await history(page)).toHaveLength(0)
        await page.getByRole('button', { name: 'Back', exact: true }).click()
        await expect(page.getByRole('textbox', { name: 'Original' })).toHaveValue('Preserved idle parent.')
        await page.getByRole('button', { name: 'Forward', exact: true }).click()
        await expect(page.locator('.translation-result')).toHaveText(fragment)
        expect(server.requests).toHaveLength(1)
        await retryTranslation(page)
        await expect(generated(page)).toBeVisible()
        await expect.poll(() => server.requests.at(-1)?.completed).toBe(true)
        expect(server.requests).toHaveLength(2)
        expect(await savedWords(page)).toEqual(before)
        expect(await history(page)).toHaveLength(1)
    })
    for (const outcome of ['success', 'failure'] as const) {
        test(`ignores a cancelled real Worker ${outcome} while a fresh read owns the preview`, async ({ configureProvider, context, extensionId, server }) => {
            await configureProvider({ apiKey: 'sk-generation', language: 'en' })
            const page = await panel(context, extensionId); await seed(page, 3); await holdGenerationReads(page)
            await page.getByRole('button', { name: 'Vocabulary', exact: true }).click(); await page.getByRole('button', { name: 'Write with vocabulary', exact: true }).click()
            await page.getByRole('button', { name: 'Cancel reading', exact: true }).click(); await page.getByRole('button', { name: 'Refresh terms', exact: true }).click()
            await releaseGenerationRead(page, 0, outcome)
            await expect(page.locator('.vocabulary-generation')).toHaveAttribute('aria-busy', 'true')
            await releaseGenerationRead(page, 1)
            await expect(page.locator('.generation-word')).toHaveCount(3)
            await expect(page.locator('.vocabulary-generation')).not.toContainText('Controlled stale')
            expect(server.requests).toHaveLength(0)
        })
    }
    test('ends an in-flight read when real vocabulary notification arrives and waits for Refresh', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-generation', language: 'en' })
        const page = await panel(context, extensionId); await seed(page, 1); await holdGenerationReads(page)
        await page.getByRole('button', { name: 'Vocabulary', exact: true }).click(); await page.getByRole('button', { name: 'Write with vocabulary', exact: true }).click()
        const options = await context.newPage(); await options.goto(`chrome-extension://${extensionId}/options.html`)
        await options.evaluate(async () => { await chrome.runtime.sendMessage({ version: 1, type: 'vocabulary.collect', payload: { term: 'new term', description: 'new explanation', sourceLanguage: 'en', targetLanguage: 'ja' } }) })
        await expect(page.locator('.vocabulary-generation')).toHaveAttribute('aria-busy', 'false')
        await releaseGenerationRead(page, 0)
        await expect(page.locator('.generation-word')).toHaveCount(0)
        await page.getByRole('button', { name: 'Refresh terms', exact: true }).click(); await releaseGenerationRead(page, 1)
        await expect(page.locator('.generation-word')).toHaveCount(2)
        expect(server.requests).toHaveLength(0)
    })
    test('recovers a saved missing action through Options Restore and Save without automatic generation', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-generation', language: 'en' })
        const options = await context.newPage(); await options.goto(`chrome-extension://${extensionId}/options.html`)
        await options.evaluate(async () => { const { settings }: { settings: Settings } = await chrome.storage.local.get('settings'); settings.actions = settings.actions.filter(action => action.id !== 'big-bang'); settings.revision += 1; await chrome.storage.local.set({ settings }) })
        const page = await panel(context, extensionId); await seed(page, 1); await preview(page)
        await expect(page.locator('.vocabulary-generation')).toContainText('This writing action is missing')
        await expect(page.getByRole('button', { name: 'Generate', exact: true })).toBeDisabled()
        await options.reload(); await options.getByRole('button', { name: 'Actions', exact: true }).click()
        await options.getByRole('button', { name: 'Restore missing built-ins', exact: true }).click()
        await expect(page.getByRole('button', { name: 'Generate', exact: true })).toBeDisabled()
        await options.getByRole('button', { name: 'Save changes', exact: true }).click()
        await expect(page.getByRole('button', { name: 'Generate', exact: true })).toBeEnabled()
        expect(server.requests).toHaveLength(0)
        await generate(page); await expect(generated(page)).toBeVisible()
        expect(server.requests).toHaveLength(1)
    })
    test('refuses an oversized restoration as a whole and appends both missing actions exactly at 100', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-generation', language: 'en' })
        const options = await context.newPage(); await options.goto(`chrome-extension://${extensionId}/options.html`)
        const configure = async (customCount: number, builtinCount: number) => options.evaluate(async ({ customCount, builtinCount }) => {
            const { settings }: { settings: Settings } = await chrome.storage.local.get('settings')
            const ids = (['translate', 'polish', 'summarize', 'analyze'] as const).slice(0, builtinCount)
            settings.actions = [...ids.map(kind => ({ id: kind, name: kind[0]!.toUpperCase() + kind.slice(1), kind, outputRenderingFormat: 'inherit' as const, overrides: [] })), ...Array.from({ length: customCount }, (_, id) => ({ id: `custom-${id}`, kind: 'custom' as const, name: `Custom ${id}`, userTemplate: '{{text}}', outputRenderingFormat: 'inherit' as const, overrides: [] }))]
            settings.revision += 1; await chrome.storage.local.set({ settings })
        }, { customCount, builtinCount })
        await configure(98, 1); await options.reload(); await options.getByRole('button', { name: 'Actions', exact: true }).click()
        await expect(options.getByRole('button', { name: 'Restore missing built-ins', exact: true })).toBeDisabled()
        await expect(options.locator('[data-settings-panel="actions"]')).toContainText('Free 4 action slots')
        expect(await pageSelectOptions(options.getByRole('combobox', { name: 'Action', exact: true }))).toHaveLength(99)
        await configure(94, 4); await options.reload(); await options.getByRole('button', { name: 'Actions', exact: true }).click()
        await options.getByRole('button', { name: 'Restore missing built-ins', exact: true }).click()
        expect(await pageSelectOptions(options.getByRole('combobox', { name: 'Action', exact: true }))).toHaveLength(100)
        await options.getByRole('button', { name: 'Save changes', exact: true }).click()
        await expect(options.getByText('Saved', { exact: true })).toBeVisible()
        const stored = await options.evaluate(async () => (await chrome.storage.local.get('settings')).settings as Settings)
        expect(stored.actions).toHaveLength(100)
        expect(stored.actions.slice(-2).map(action => [action.id, action.name])).toEqual([['big-bang', 'Big Bang'], ['make-sentences', 'Make Sentences']])
        expect(server.requests).toHaveLength(0)
    })
    for (const actionId of ['big-bang', 'make-sentences'] as const) {
        test(`validates ordinary ${actionId} input before HTTP and runs a valid list explicitly`, async ({ configureProvider, context, extensionId, server }) => {
            await configureProvider({ apiKey: 'sk-generation', language: 'en' })
            const page = await panel(context, extensionId)
            await openTaskOptions(page); await choosePageSelect(page.getByRole('combobox', { name: 'Action', exact: true }), actionId)
            await expect(page.locator('main')).toContainText('One word or phrase per line')
            await page.getByRole('textbox', { name: 'Original' }).fill('same\nSAME')
            await page.getByRole('button', { name: 'Run action', exact: true }).click()
            await expect(page.getByRole('alert')).toContainText('ten distinct terms')
            expect(server.requests).toHaveLength(0)
            await page.getByRole('textbox', { name: 'Original' }).fill('ice  cream\r\nword')
            await page.getByRole('button', { name: 'Run action', exact: true }).click()
            await expect(generated(page)).toBeVisible()
            expect(server.requests).toHaveLength(1)
            expect(JSON.parse((server.requests[0]!.body as { messages: { content: string }[] }).messages[1]!.content)).toEqual({ terms: ['ice cream', 'word'] })
        })
    }
    test('downloads a current complete backup with the two kinds and writing history, then imports without a request', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-generation', language: 'en' })
        const page = await panel(context, extensionId); await seed(page, 3); const before = await savedWords(page); await preview(page)
        await page.getByRole('radio', { name: 'Example sentences', exact: true }).check(); await generate(page); await expect(generated(page)).toBeVisible()
        const options = await context.newPage(); await options.goto(`chrome-extension://${extensionId}/options.html`); await openGeneralGroup(options, 'data')
        const downloadPromise = options.waitForEvent('download')
        await options.getByRole('button', { name: 'Export backup', exact: true }).click()
        const download = await downloadPromise, filename = test.info().outputPath('generated-backup.json')
        await download.saveAs(filename)
        const backup = JSON.parse(await readFile(filename, 'utf8')) as { settings: Settings; history: HistoryItemV1[]; vocabulary: VocabularyItemV1[] }
        expect(backup.settings.actions.slice(-2).map(action => action.kind)).toEqual(['big-bang', 'make-sentences'])
        expect(backup.history.some(item => item.actionId === 'make-sentences')).toBe(true)
        expect(backup.vocabulary).toEqual(expect.arrayContaining(before))
        await chooseBackupFile(options.locator('input[type="file"]'), filename)
        await options.locator('[data-backup-summary]').getByRole('button', { name: 'Import', exact: true }).click()
        await options.locator('[data-backup-summary]').getByRole('button', { name: 'Import now', exact: true }).click()
        await expect(options.locator('[data-backup-results]')).toBeVisible()
        await expect(options.locator('[data-backup-results] .alert')).toHaveCount(0)
        expect(server.requests).toHaveLength(1)
        expect(await savedWords(page)).toEqual(before)
    })
})
