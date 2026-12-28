import type { Settings, VocabularyItemV1 } from '@limid/contracts'
import type { BackupFileV1 } from '@limid/contracts/backup'
import type { BrowserContext, Page } from '@playwright/test'
import { card, expect, test } from '../fixtures/extension'
import { chooseQuickSource } from '../fixtures/navigation'
import { downloadBackup } from '../fixtures/backup-snapshot'
import { openGeneralGroup } from '../fixtures/options-navigation'
import { choosePageSelect } from '../fixtures/page-controls'
import { deleteSavedRecord, showRecordDetails } from '../fixtures/panel-records'
import { importVocabulary, openVocabulary, requestVocabulary, storedVocabulary } from '../fixtures/vocabulary-consistency'
import { configureWordHover, hoverWord, openWordPanel, quickWordResult, wordData, wordPopup } from '../fixtures/word-hover'
import { wordRequest } from '../fixtures/word-hover-server'
import { vocabularyKey } from '../../src/test-utils/vocabulary-key'

/** A saved word is its language and its spelling. */
const saveWord = (page: Page) => page.locator('.result-actions').getByRole('button', { name: /^(Save word|Saved|Saving…)$/ })
const rows = (page: Page) => page.locator('.vocabulary-item')
const terms = (page: Page) => page.locator('.vocabulary-term')

async function translateFrom(page: Page, text: string, language: string): Promise<void> {
    await page.getByRole('textbox', { name: 'Original', exact: true }).fill(text)
    await choosePageSelect(page.getByRole('combobox', { name: 'From', exact: true }), language)
    await page.locator('.run-bar > button.primary').click()
    await expect(page.locator('main')).toHaveAttribute('data-status', 'completed')
}
async function openOptions(context: BrowserContext, extensionId: string): Promise<Page> {
    const page = await context.newPage()
    await page.goto(`chrome-extension://${extensionId}/options.html`)
    await openGeneralGroup(page, 'data')
    return page
}
async function explicitSource(options: Page, targetLanguage: 'auto' | 'en'): Promise<void> {
    await options.evaluate(async targetLanguage => {
        const { settings }: { settings: Settings } = await chrome.storage.local.get('settings')
        settings.translation = { ...settings.translation, sourceLanguage: 'zh-Hans', targetLanguage }
        settings.quickCard = { ...settings.quickCard, startPinned: true }
        settings.revision += 1
        await chrome.storage.local.set({ settings })
    }, targetLanguage)
}
const sample = (sourceLanguage: 'de' | 'en' | 'fr', term: string, index: number): VocabularyItemV1 => ({
    schemaVersion: 1, id: `test-${sourceLanguage}-${index}`, dedupeKey: vocabularyKey(term, sourceLanguage), term,
    description: sourceLanguage === 'de' ? '毒药；毒素。' : '礼物；天赋。', sourceLanguage, targetLanguage: 'zh-Hans',
    createdAt: 1000 + index, updatedAt: 2000 + index, reviewCount: index,
})

test.describe('vocabulary entries by language', () => {
    test('German and English Gift are saved, shown and removed separately', async ({ configureProvider, context, extensionId, serviceWorker }) => {
        await configureProvider({ apiKey: 'sk-word', language: 'en' })
        const page = await openWordPanel(context, extensionId)
        await translateFrom(page, 'Gift', 'de')
        await saveWord(page).click(); await expect(saveWord(page)).toHaveText('Saved')
        await translateFrom(page, 'gift', 'en')
        await expect(saveWord(page)).toHaveText('Save word')
        await saveWord(page).click(); await expect(saveWord(page)).toHaveText('Saved')
        const stored = await storedVocabulary(serviceWorker)
        expect(stored.map(item => [item.term, item.sourceLanguage, item.dedupeKey]).sort()).toEqual([
            ['Gift', 'de', vocabularyKey('gift', 'de')], ['gift', 'en', vocabularyKey('gift', 'en')],
        ])

        const list = await openVocabulary(context, extensionId)
        await expect(terms(list)).toHaveText(['gift · English', 'Gift · German'])
        await deleteSavedRecord(rows(list).filter({ hasText: 'German' }))
        await expect(terms(list)).toHaveText(['gift'])
        expect((await storedVocabulary(serviceWorker)).map(item => item.sourceLanguage)).toEqual(['en'])

        // The English result stays saved; the German one can be saved again.
        await expect(saveWord(page)).toHaveText('Saved')
        await page.getByRole('button', { name: 'Back', exact: true }).click()
        await expect(page.getByRole('textbox', { name: 'Original', exact: true })).toHaveValue('Gift')
        await expect(saveWord(page)).toHaveText('Save word')
    })

    test('a regional variant updates the same entry', async ({ configureProvider, context, extensionId, serviceWorker }) => {
        await configureProvider({ apiKey: 'sk-word', language: 'en' })
        const page = await openWordPanel(context, extensionId)
        await translateFrom(page, 'colour', 'en-GB')
        await saveWord(page).click(); await expect(saveWord(page)).toHaveText('Saved')
        await translateFrom(page, 'colour', 'en')
        await expect(saveWord(page)).toHaveText('Saved')
        expect(await storedVocabulary(serviceWorker)).toHaveLength(1)
    })

    test('export, clear and import keep both languages of one spelling', async ({ configureProvider, context, extensionId, serviceWorker }) => {
        await configureProvider({ apiKey: 'sk-word', language: 'en' })
        const options = await openOptions(context, extensionId)
        expect(await importVocabulary(options, [sample('en', 'gift', 0), sample('de', 'Gift', 1)])).toMatchObject({ payload: { added: 2, updated: 0 } })
        const before = await storedVocabulary(serviceWorker)
        expect(before).toHaveLength(2)
        const { file }: { file: BackupFileV1 } = await downloadBackup(options)
        expect(file.vocabulary).toHaveLength(2)
        expect(await requestVocabulary(options, { version: 1, type: 'vocabulary.clear' })).toEqual({ version: 1, type: 'ok' })
        // A file whose keys come from the spelling alone gets them recomputed.
        const old = file.vocabulary!.map(item => ({ ...item, dedupeKey: 'a'.repeat(64) }))
        expect(await importVocabulary(options, old)).toMatchObject({ payload: { added: 2, updated: 0 } })
        expect(await storedVocabulary(serviceWorker)).toEqual(before)
        expect(await importVocabulary(options, old)).toMatchObject({ payload: { added: 0, updated: 0, skipped: 2 } })
    })

    // A fixed target stays fixed; an automatic one turns back to the other language of the pair.
    for (const [surface, target, explained] of [['panel', 'en', 'en'], ['quick', 'auto', 'zh-Hans']] as const) test(`a word in a ${surface} translation from Chinese to ${target} is read as English`, async ({ configureProvider, context, extensionId, openFixturePage, server, serviceWorker }) => {
        await configureProvider({ apiKey: 'sk-hover', language: 'en' })
        const options = await configureWordHover(context, extensionId)
        await explicitSource(options, target)
        const page = surface === 'panel' ? await openWordPanel(context, extensionId) : await openFixturePage('card')
        const root = surface === 'panel' ? page.locator('main') : card(page)
        const result = surface === 'panel' ? page.locator('.translation-result') : quickWordResult(page)
        if (surface === 'panel') {
            await page.getByRole('textbox', { name: 'Original', exact: true }).fill('细心的读者会认真学习生词。')
            await page.locator('.run-bar > button.primary').click()
        } else {
            await page.locator('#para').evaluate(node => { node.textContent = '细心的读者会认真学习生词。' })
            await chooseQuickSource(page, '#para')
        }
        await expect(root).toHaveAttribute('data-status', 'completed')

        await hoverWord(page, result)
        await expect(wordPopup(page)).toContainText('attentive and thoughtful')
        const preview = server.requests.at(-1)!
        expect(wordRequest(preview)).toEqual({ mode: 'preview', term: 'careful' })
        const [instructions, word] = (preview.body as { messages: { content: string }[] }).messages
        expect(instructions!.content).toContain(`definitions in ${explained === 'en' ? 'English' : 'Simplified Chinese'}`)
        expect(JSON.parse(word!.content)).toEqual({ word: 'careful', sourceLanguage: 'en' })
        await wordPopup(page).getByRole('button', { name: 'Save word', exact: true }).click()
        await expect(wordPopup(page).getByRole('button', { name: 'Remove word', exact: true })).toBeVisible()
        expect(await storedVocabulary(serviceWorker)).toEqual([expect.objectContaining({ term: 'careful', sourceLanguage: 'en', targetLanguage: explained, dedupeKey: vocabularyKey('careful', 'en') })])

        await wordPopup(page).getByRole('button', { name: 'Open full definition', exact: true }).click()
        await expect(result.locator('.dictionary-term')).toHaveText('careful')
        await expect(root).toHaveAttribute('data-status', 'completed')
        await expect(root.locator('.result-language')).toHaveAttribute('data-source-kind', 'context')
        await expect(root.locator('.result-language')).toHaveAttribute('data-target-language', explained)
        // Opening the word again counts as a review of the one English entry; its history row has the same language.
        const data = await wordData(options)
        expect(data.vocabulary).toHaveLength(1); expect(data.vocabulary[0]).toMatchObject({ sourceLanguage: 'en', reviewCount: 1 })
        expect(data.history.find(row => row.wordLookup)).toMatchObject({ text: 'careful', sourceLanguage: 'en', targetLanguage: explained })
        await expect(root.getByRole('button', { name: 'Saved', exact: true })).toBeVisible()
    })

    for (const variant of [
        { locale: 'en', theme: 'light', width: 480, fontSize: 'default' },
        { locale: 'zh-CN', theme: 'dark', width: 320, fontSize: 'large' },
    ] as const) test(`shared spellings are readable in ${variant.locale} ${variant.theme} ${variant.width}`, async ({ configureProvider, context, extensionId }, info) => {
        await configureProvider({ apiKey: 'sk-word', language: variant.locale, theme: variant.theme, fontSize: variant.fontSize })
        const long = 'internationalization'.repeat(3)
        await importVocabulary(await openOptions(context, extensionId), [sample('en', 'gift', 1), sample('de', 'Gift', 2), sample('en', 'careful', 3), sample('en', long, 4), sample('fr', long, 5)])
        const page = await openVocabulary(context, extensionId, variant.locale)
        await page.setViewportSize({ width: variant.width, height: 640 })
        const names = variant.locale === 'en' ? { de: 'German', en: 'English', fr: 'French' } : { de: '德语', en: '英语', fr: '法语' }
        await expect(terms(page)).toHaveText([`${long} · ${names.fr}`, `${long} · ${names.en}`, 'careful', `Gift · ${names.de}`, `gift · ${names.en}`])
        for (const language of await page.locator('.vocabulary-language').all()) await expect(language).toBeVisible()
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)
        await page.screenshot({ path: info.outputPath('vocabulary-shared-spellings.png') })
        await showRecordDetails(rows(page).nth(3))
        await page.screenshot({ path: info.outputPath('vocabulary-shared-details.png') })
    })
})
