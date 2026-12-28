import { openGeneralGroup } from '../fixtures/options-navigation'
import { deleteSavedRecord, restoreSavedRecord, showRecordDetails } from '../fixtures/panel-records'
import type { BrowserContext, Page } from '@playwright/test'
import { card, expect, expectFreshWorker, selectElementText, stopExtensionWorker, test, trigger, retryTranslation } from '../fixtures/extension'
import { WORD_TEXT } from '../fixtures/fixture-server'

/**
 * Dictionary mode for single words and the vocabulary. `sk-word` streams a dictionary-style entry;
 * `sk-ok` streams the usual sentence.
 */

async function openWorkspace(context: BrowserContext, extensionId: string): Promise<Page> {
    const page = await context.newPage()
    await page.goto(`chrome-extension://${extensionId}/sidepanel.html`)
    await expect(page.getByRole('textbox', { name: 'Original' })).toBeVisible()
    return page
}

async function openSettings(context: BrowserContext, extensionId: string): Promise<Page> {
    const page = await context.newPage()
    await page.goto(`chrome-extension://${extensionId}/options.html`)
    await expect(page.getByRole('button', { name: 'Add provider', exact: true })).toBeVisible()
    await openGeneralGroup(page, 'learning')
    return page
}

async function saveSettings(page: Page): Promise<void> {
    const button = page.getByRole('button', { name: 'Save changes', exact: true })
    await button.click()
    await expect(button).toBeDisabled()
    await expect(page.locator('.save-state').filter({ hasText: /^Saved$/ })).toBeVisible()
}

async function translateInWorkspace(page: Page, text: string): Promise<void> {
    await page.getByRole('textbox', { name: 'Original' }).fill(text)
    await page.getByRole('button', { name: 'Translate', exact: true }).click()
    await expect(page.locator('main')).toHaveAttribute('data-status', 'completed', { timeout: 15_000 })
}

const vocabularyTab = (page: Page) => page.getByRole('button', { name: 'Vocabulary', exact: true })
const words = (page: Page) => page.locator('.vocabulary-item')
const saveWord = (page: Page) => page.locator('.result-actions').getByRole('button', { name: /Save word|Saved|Saving…/ })
const systemPrompt = (body: unknown): string => (body as { messages: { role: string; content: string }[] }).messages[0]?.content ?? ''

test.describe('vocabulary and dictionary mode', () => {
    test('a single word gets the dictionary prompt and badge; a phrase does not', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-word' })
        const page = await openWorkspace(context, extensionId)
        await translateInWorkspace(page, 'serendipity')
        expect(server.requests).toHaveLength(1)
        expect(systemPrompt(server.requests[0]!.body)).toContain('dictionary')
        expect((server.requests[0]!.body as { messages: { content: string }[] }).messages[1]?.content).toBe('Look up this word: serendipity')
        await expect(page.locator('.result-panel .badge').filter({ hasText: 'Dictionary' })).toBeVisible()
        await expect(page.locator('.translation-result')).toContainText('机缘巧合')
        await translateInWorkspace(page, 'ice cream')
        expect(server.requests).toHaveLength(2)
        expect(systemPrompt(server.requests[1]!.body)).not.toContain('dictionary')
        await expect(page.locator('.result-panel .badge').filter({ hasText: 'Dictionary' })).toHaveCount(0)
    })

    test('Save word stores the entry, toggles to Saved and survives a worker restart', async ({ configureProvider, context, extensionId, serviceWorker, server }, testInfo) => {
        await configureProvider({ apiKey: 'sk-word' })
        let page = await openWorkspace(context, extensionId)
        await translateInWorkspace(page, 'serendipity')
        await expect(saveWord(page)).toHaveText('Save word')
        await saveWord(page).click()
        await expect(saveWord(page)).toHaveText('Saved')
        await expect(saveWord(page)).toHaveAttribute('aria-pressed', 'true')
        await vocabularyTab(page).click()
        await expect(words(page)).toHaveCount(1)
        await expect(words(page).first().locator('.vocabulary-term')).toHaveText('serendipity')
        await expect(words(page).first().locator('.vocabulary-description')).toContainText('机缘巧合')
        await expect(await showRecordDetails(words(page).first())).toContainText('Not reviewed yet')
        await expect(page.locator('.vocabulary-panel .record-summary [role="status"]')).toHaveText('All vocabulary · 1 word')
        await page.screenshot({ path: testInfo.outputPath('vocabulary.png'), fullPage: true })
        // Looking the saved word up again bumps its review count without adding an entry.
        await page.getByRole('button', { name: 'Translate workspace', exact: true }).click()
        await retryTranslation(page)
        await expect(page.locator('main')).toHaveAttribute('data-status', 'completed')
        expect(server.requests).toHaveLength(2)
        await vocabularyTab(page).click()
        await expect(words(page)).toHaveCount(1)
        await expect(await showRecordDetails(words(page).first())).toContainText('Reviewed 1 time')
        await page.close()
        page = await openWorkspace(context, extensionId)
        await stopExtensionWorker(context, serviceWorker, page)
        await page.reload()
        await expectFreshWorker(context, serviceWorker)
        await vocabularyTab(page).click()
        await expect(words(page)).toHaveCount(1)
        await expect(words(page).first().locator('.vocabulary-term')).toHaveText('serendipity')
    })

    test('the Quick UI saves a word through the worker and the side panel follows', async ({ configureProvider, openFixturePage, context, extensionId }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const panel = await openWorkspace(context, extensionId)
        await vocabularyTab(panel).click()
        await expect(words(panel)).toHaveCount(0)
        const source = await openFixturePage('word')
        await selectElementText(source, '#word')
        await trigger(source).click()
        await expect(card(source)).toHaveAttribute('data-status', 'completed', { timeout: 15_000 })
        const button = card(source).getByRole('button', { name: /Save word|Saved|Saving…/ })
        await expect(button).toHaveAccessibleName('Save word')
        await button.click()
        await expect(button).toHaveAccessibleName('Saved')
        await expect(words(panel)).toHaveCount(1)
        await expect(words(panel).first().locator('.vocabulary-term')).toHaveText('Serendipity')
        // The page bundle carries no page-only vocabulary requests.
        const html = await source.content()
        expect(html).not.toContain('vocabulary.list')
        // Changes made in the side panel reach the open card too.
        await deleteSavedRecord(words(panel).first())
        await expect(words(panel)).toHaveCount(0)
        await expect(button).toHaveAccessibleName('Save word')
        await panel.getByRole('button', { name: 'Translate workspace', exact: true }).click()
        await panel.getByRole('textbox', { name: 'Original' }).fill('Serendipity')
        await panel.getByRole('button', { name: 'Translate', exact: true }).click()
        await expect(panel.locator('main')).toHaveAttribute('data-status', 'completed', { timeout: 15_000 })
        await saveWord(panel).click()
        await expect(saveWord(panel)).toHaveText('Saved')
        await expect(button).toHaveAccessibleName('Saved')
        await button.click()
        await expect(button).toHaveAccessibleName('Save word')
        await expect(saveWord(panel)).toHaveText('Save word')
    })

    test('auto-collect saves single words you look up and never phrases', async ({ configureProvider, context, extensionId }) => {
        await configureProvider({ apiKey: 'sk-word' })
        const options = await openSettings(context, extensionId)
        await options.getByRole('checkbox', { name: 'Automatically save single words you look up' }).check()
        await saveSettings(options)
        const page = await openWorkspace(context, extensionId)
        await translateInWorkspace(page, 'ice cream')
        await vocabularyTab(page).click()
        await expect(words(page)).toHaveCount(0)
        await page.getByRole('button', { name: 'Translate workspace', exact: true }).click()
        await translateInWorkspace(page, 'serendipity')
        await expect(saveWord(page)).toHaveText('Saved')
        await translateInWorkspace(page, 'Serendipity')
        await vocabularyTab(page).click()
        await expect(words(page)).toHaveCount(1)
        await expect(await showRecordDetails(words(page).first())).toContainText('Reviewed 1 time')
        await expect(options.locator('text=/1 word saved/')).toBeVisible()
    })

    test('vocabulary entries can be searched, opened without a request, deleted and cleared', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-word' })
        const page = await openWorkspace(context, extensionId)
        await translateInWorkspace(page, 'serendipity')
        await saveWord(page).click()
        await expect(saveWord(page)).toHaveText('Saved')
        await translateInWorkspace(page, 'ubiquitous')
        await saveWord(page).click()
        await expect(saveWord(page)).toHaveText('Saved')
        expect(server.requests).toHaveLength(2)
        // Leave unrelated text in the workspace so opening an entry has to ask first.
        await page.getByRole('textbox', { name: 'Original' }).fill('Unrelated draft')
        await vocabularyTab(page).click()
        await expect(words(page)).toHaveCount(2)
        // Both entries carry the same fixture explanation, so search by the term only the second one has.
        await page.getByRole('searchbox', { name: 'Search vocabulary' }).fill('ubiq')
        await expect(words(page)).toHaveCount(1)
        await restoreSavedRecord(words(page).first())
        await expect(page.locator('.record-restore')).toHaveCount(0)
        await expect(page.getByRole('textbox', { name: 'Original' })).toHaveValue('ubiquitous')
        await expect(page.locator('.translation-result')).toContainText(WORD_TEXT.slice(0, 11))
        await expect(page.locator('main')).toHaveAttribute('data-status', 'completed')
        await expect(saveWord(page)).toHaveText('Saved')
        expect(server.requests).toHaveLength(2)
        await vocabularyTab(page).click()
        await page.getByRole('searchbox', { name: 'Search vocabulary' }).fill('')
        await expect(words(page)).toHaveCount(2)
        await deleteSavedRecord(words(page).first())
        await expect(words(page)).toHaveCount(1)
        await page.getByRole('button', { name: 'Clear all', exact: true }).click()
        await page.getByRole('button', { name: 'Delete all words', exact: true }).click()
        await expect(words(page)).toHaveCount(0)
        await expect(page.getByText('Words you save from a result will appear here.')).toBeVisible()
    })

    test('turning dictionary mode off translates single words normally', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const options = await openSettings(context, extensionId)
        await options.getByRole('checkbox', { name: 'Look up single words as a dictionary' }).uncheck()
        await saveSettings(options)
        const page = await openWorkspace(context, extensionId)
        await translateInWorkspace(page, 'serendipity')
        expect(systemPrompt(server.requests[0]!.body)).not.toContain('dictionary')
        await expect(page.locator('.result-panel .badge').filter({ hasText: 'Dictionary' })).toHaveCount(0)
        // Saving still works for a plain translation of a word.
        await expect(saveWord(page)).toHaveText('Save word')
    })
})
