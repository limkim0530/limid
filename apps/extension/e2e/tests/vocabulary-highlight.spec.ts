import type { BrowserContext, Page } from '@playwright/test'
import { HIGHLIGHT_NAME } from '../../src/features/vocabulary-highlight/highlight-style'
import { optionsMessages } from '../../src/i18n/messages/options'
import { expect, stopExtensionWorker, test } from '../fixtures/extension'
import { openGeneralGroup } from '../fixtures/options-navigation'
import { importVocabulary, requestVocabulary } from '../fixtures/vocabulary-consistency'
import { changeSettings, expectMarked, LONG_PAGE_PARAGRAPHS, markedWords, openReader, savedWord, serveReader } from '../fixtures/vocabulary-highlight'

/** Saved words are marked in web pages, only when the user asks for it. */
async function openOptions(context: BrowserContext, extensionId: string): Promise<Page> {
    const page = await context.newPage()
    await page.goto(`chrome-extension://${extensionId}/options.html`)
    return page
}
const ARTICLE_WORDS = ['device', 'take care of', 'ice cream', 'ice', 'DEVICE']
const words = () => ['device', 'take care of', 'ice', 'ice cream', 'art'].map((term) => savedWord(term))

test.describe('saved words in web pages', () => {
    test.beforeEach(async ({ configureProvider, context }) => {
        await configureProvider({ apiKey: 'sk-ok', language: 'en' })
        await serveReader(context)
    })

    test('is off until the setting is turned on, follows the vocabulary and leaves the page alone', async ({ context, extensionId }) => {
        const options = await openOptions(context, extensionId)
        await importVocabulary(options, words())
        const page = await openReader(context, extensionId, '/article')
        const html = await page.evaluate(() => document.body.innerHTML)
        const text = await page.evaluate(() => document.body.innerText)

        await openGeneralGroup(options, 'learning')
        const setting = options.getByRole('checkbox', { name: optionsMessages.en['vocabulary.highlight'], exact: true })
        await expect(setting).not.toBeChecked()
        expect(await markedWords(page)).toEqual([])
        expect(await page.evaluate(() => performance.getEntriesByType('resource').filter(({ name }) => name.includes('vocabulary-highlight')).length)).toBe(0)

        const save = options.getByRole('button', { name: optionsMessages.en['save.button'], exact: true })
        await setting.check()
        await save.click()
        await expect(save).toBeDisabled()
        await expectMarked(page, ARTICLE_WORDS)
        // The kernel adds its own host for the selection button at the end of <body>; the page's nodes stay as they were.
        expect(await page.evaluate(() => document.body.innerHTML)).toBe(html)
        expect(await page.evaluate(() => document.body.innerText)).toBe(text)

        await requestVocabulary(options, { version: 1, type: 'vocabulary.forget', id: savedWord('ice cream').id })
        await expectMarked(page, ['device', 'take care of', 'ice', 'ice', 'DEVICE'])
        await requestVocabulary(options, { version: 1, type: 'vocabulary.collect', payload: { term: 'Smart', description: 'x', sourceLanguage: 'en', targetLanguage: 'zh-Hans' } })
        await expectMarked(page, ['device', 'take care of', 'ice', 'smart', 'ice', 'DEVICE'])

        await setting.uncheck()
        await save.click()
        await expectMarked(page, [])
        expect(await page.evaluate((name) => CSS.highlights.has(name) || document.adoptedStyleSheets.length > 0, HIGHLIGHT_NAME)).toBe(false)
    })

    test('follows a page that changes and only registers words near the viewport', async ({ context, extensionId, serviceWorker }) => {
        const options = await openOptions(context, extensionId)
        await importVocabulary(options, words())
        await changeSettings(options, { highlight: true })
        const page = await openReader(context, extensionId, '/article')
        await expectMarked(page, ARTICLE_WORDS)
        await page.evaluate(() => { document.querySelector('#last')!.insertAdjacentHTML('afterend', '<section><p id="added">one more device</p></section>') })
        await expectMarked(page, [...ARTICLE_WORDS, 'device'])
        await page.evaluate(() => { document.querySelector('#added')!.firstChild!.nodeValue = 'melting ice' })
        await expectMarked(page, [...ARTICLE_WORDS, 'ice'])
        await page.evaluate(() => { document.querySelector('#added')!.parentElement!.remove(); document.querySelector('#first')!.remove() })
        await expectMarked(page, ARTICLE_WORDS.slice(1))
        await page.close()

        const long = await openReader(context, extensionId, '/long')
        const marked = (id: number) => long.evaluate(({ name, id }) => [...CSS.highlights.get(name) as unknown as Set<AbstractRange> ?? []]
            .some(({ startContainer }) => startContainer.parentElement?.id === `p${id}`), { name: HIGHLIGHT_NAME, id })
        await expect.poll(() => marked(0)).toBe(true)
        expect((await markedWords(long)).length).toBeLessThan(100)
        // The worker is gone by the time the reader reaches the end.
        await stopExtensionWorker(context, serviceWorker, long)
        await long.bringToFront()
        await long.evaluate(() => { window.scrollTo(0, document.documentElement.scrollHeight) })
        await expect.poll(() => marked(LONG_PAGE_PARAGRAPHS - 1)).toBe(true)
        await expect.poll(() => marked(0)).toBe(false)
        expect((await markedWords(long)).length).toBeLessThan(100)
        await long.evaluate(() => { window.scrollTo(0, 0) })
        await expect.poll(() => marked(0)).toBe(true)
    })

    test('stops on paused and excluded sites, and works in frames', async ({ context, extensionId }) => {
        const options = await openOptions(context, extensionId)
        await importVocabulary(options, words())
        await changeSettings(options, { highlight: true })
        const page = await openReader(context, extensionId, '/frame')
        const child = page.frame({ name: 'child' })!
        await expectMarked(child, ARTICLE_WORDS)
        await expectMarked(page, [])
        await changeSettings(options, { paused: true })
        await expectMarked(child, [])
        await changeSettings(options, { paused: false })
        await expectMarked(child, ARTICLE_WORDS)
        await changeSettings(options, { excluded: ['reader.test'] })
        await expectMarked(child, [])
        const other = await openReader(context, extensionId, '/article')
        expect(await markedWords(other)).toEqual([])
        await changeSettings(options, { excluded: [] })
        await expectMarked(other, ARTICLE_WORDS)
    })

    test('marks visible text that only screen readers skip, but no code layers and icons', async ({ context, extensionId }) => {
        const options = await openOptions(context, extensionId)
        await importVocabulary(options, words())
        await changeSettings(options, { highlight: true })
        const page = await openReader(context, extensionId, '/banner')
        await expectMarked(page, ['device', 'ice cream'])
        // Dialogs often hide the rest of the page from screen readers; it is still visible behind them.
        await page.evaluate(() => { document.querySelector('.banner')!.setAttribute('aria-hidden', 'true') })
        await page.locator('.banner').evaluate((banner) => { banner.append('Another device') })
        await expectMarked(page, ['device', 'ice cream', 'device'])
    })

    test('marks a page with a strict policy without disturbing selection', async ({ context, extensionId }) => {
        const options = await openOptions(context, extensionId)
        await importVocabulary(options, words())
        await changeSettings(options, { highlight: true })
        const page = await openReader(context, extensionId, '/strict')
        await expectMarked(page, ['device'])
        const style = await page.evaluate((name) => {
            const { backgroundColor, textDecorationLine } = getComputedStyle(document.querySelector('p')!, `::highlight(${name})`)
            return { backgroundColor, textDecorationLine }
        }, HIGHLIGHT_NAME)
        expect(style.backgroundColor).not.toBe('rgba(0, 0, 0, 0)')
        expect(style.textDecorationLine).toBe('underline')
        const paragraph = page.locator('p')
        const expected = await paragraph.evaluate((element) => element.textContent)
        await paragraph.click({ clickCount: 3 })
        expect((await page.evaluate(() => document.getSelection()?.toString()))?.trim()).toBe(expected?.trim())
        await expectMarked(page, ['device'])
    })

    test('keeps German and English Gift apart, whatever the page template declares', async ({ context, extensionId }) => {
        const options = await openOptions(context, extensionId)
        await changeSettings(options, { highlight: true, autoTargets: { first: 'en', second: 'de' } })
        // The German article is served with lang="en".
        const page = await openReader(context, extensionId, '/german')
        await importVocabulary(options, [savedWord('Gift', 'de')])
        await expectMarked(page, ['Gift'])
        await importVocabulary(options, [savedWord('gift', 'en')])
        await expectMarked(page, ['Gift', 'gift'])
        await requestVocabulary(options, { version: 1, type: 'vocabulary.forget', id: savedWord('Gift', 'de').id })
        await expectMarked(page, ['gift'])
    })
})
