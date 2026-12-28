import type { BrowserContext, Page } from '@playwright/test'
import { showRecordDetails } from '../fixtures/panel-records'
import { expect, expectFreshWorker, stopExtensionWorker, test } from '../fixtures/extension'

async function openPanel(context: BrowserContext, extensionId: string): Promise<Page> {
    const page = await context.newPage()
    await page.goto(`chrome-extension://${extensionId}/sidepanel.html`)
    await expect(page.getByRole('button', { name: 'Vocabulary', exact: true })).toBeVisible()
    return page
}

/** Seed through the real page-to-worker boundary; no production E2E seams or direct database access. */
async function saveWords(page: Page, count: number): Promise<void> {
    await page.evaluate(async (count) => {
        for (let index = 0; index < count; index += 1) {
            await chrome.runtime.sendMessage({ version: 1, type: 'vocabulary.collect', payload: {
                term: `word${index}`, description: `**word${index}**\n\nSaved explanation ${index}.`, sourceLanguage: 'en', targetLanguage: 'zh-Hans',
            } })
        }
    }, count)
}

async function savedCounts(page: Page): Promise<{ term: string; reviewCount: number }[]> {
    return page.evaluate(async () => {
        const response: {
            type: string; payload: { items: { term: string; reviewCount: number }[] }
        } = await chrome.runtime.sendMessage({ version: 1, type: 'vocabulary.list', payload: { limit: 100 } })
        if (response.type !== 'vocabulary.page') throw new Error('Vocabulary list failed')
        return response.payload.items.map(({ term, reviewCount }) => ({ term, reviewCount }))
    })
}

test.describe('local vocabulary review', () => {
    test('reviews ten distinct words from the whole vocabulary, hides answers and counts only revealed words', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-ok', language: 'en' })
        const page = await openPanel(context, extensionId)
        await page.setViewportSize({ width: 400, height: 800 })
        await saveWords(page, 12)
        await page.getByRole('button', { name: 'Vocabulary', exact: true }).click()
        await expect(page.locator('.vocabulary-item')).toHaveCount(12)
        // Review covers the whole vocabulary, even while the list is filtered to one word.
        await page.getByRole('searchbox', { name: 'Search vocabulary' }).fill('word11')
        await expect(page.locator('.vocabulary-item')).toHaveCount(1)
        await page.getByRole('button', { name: 'Start review', exact: true }).click()
        const review = page.getByRole('region', { name: 'Vocabulary review', exact: true })
        const seen: string[] = []
        for (let index = 0; index < 10; index += 1) {
            await expect(review).toContainText(`Word ${index + 1} of 10`)
            const term = await review.locator('#review-term').innerText()
            expect(seen).not.toContain(term)
            seen.push(term)
            await expect(review.locator('#review-answer')).toBeHidden()
            await expect(review).not.toContainText('Saved explanation')
            if (index === 0) await page.screenshot({ path: test.info().outputPath('review-hidden-light-400.png'), fullPage: true })
            if (index === 0) await review.getByRole('button', { name: 'Skip', exact: true }).click()
            else {
                await review.getByRole('button', { name: 'Reveal answer', exact: true }).click()
                await expect(review).toContainText('Reviewed 1 time')
                await expect(review.locator('.ai-markdown strong')).toHaveText(term)
                await review.getByRole('button', { name: index === 9 ? 'Finish round' : 'Next word', exact: true }).click()
            }
        }
        await expect(review).toContainText('9 reviewed · 1 skipped')
        await page.screenshot({ path: test.info().outputPath('review-summary-light-400.png'), fullPage: true })
        const stored = await savedCounts(page)
        expect(stored).toHaveLength(12)
        expect(stored.reduce((sum, item) => sum + item.reviewCount, 0)).toBe(9)
        expect(stored.find((item) => item.term === seen[0])?.reviewCount).toBe(0)
        expect(stored.filter((item) => item.reviewCount === 1).map((item) => item.term).sort()).toEqual(seen.slice(1).sort())
        await review.getByRole('button', { name: 'Review another round', exact: true }).click()
        await expect(review).toContainText('Word 1 of 10')
        await expect(review.locator('#review-answer')).toBeHidden()
        await review.getByRole('button', { name: 'Back to vocabulary', exact: true }).click()
        await expect(page.getByRole('searchbox', { name: 'Search vocabulary' })).toHaveValue('word11')
        expect(server.requests).toHaveLength(0)
    })

    test('works without a provider, handles an empty library and persists counts across a worker restart', async ({ clearSettings, context, extensionId, serviceWorker, server }) => {
        await clearSettings()
        const page = await openPanel(context, extensionId)
        await page.getByRole('button', { name: 'Vocabulary', exact: true }).click()
        await expect(page.getByRole('button', { name: 'Start review', exact: true })).toBeDisabled()
        await saveWords(page, 1)
        await expect(page.getByRole('button', { name: 'Start review', exact: true })).toBeEnabled()
        await page.getByRole('button', { name: 'Start review', exact: true }).click()
        await expect(page.locator('#review-term')).toHaveText('word0')
        await page.getByRole('button', { name: 'Reveal answer', exact: true }).click()
        await expect(page.getByRole('button', { name: 'Finish round', exact: true })).toBeVisible()
        await page.getByRole('button', { name: 'Finish round', exact: true }).click()
        await expect(page.locator('.review-summary')).toContainText('1 reviewed · 0 skipped')
        await stopExtensionWorker(context, serviceWorker, page)
        await page.reload()
        await expectFreshWorker(context, serviceWorker)
        await page.getByRole('button', { name: 'Vocabulary', exact: true }).click()
        await expect(await showRecordDetails(page.locator('.vocabulary-item'))).toContainText('Reviewed 1 time')
        expect(server.requests).toHaveLength(0)
    })

    test('handles deletion in another Options window without recreating the word', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-ok', language: 'en' })
        const page = await openPanel(context, extensionId)
        await saveWords(page, 1)
        await page.getByRole('button', { name: 'Vocabulary', exact: true }).click()
        await page.getByRole('button', { name: 'Start review', exact: true }).click()
        await expect(page.locator('#review-term')).toHaveText('word0')
        const options = await context.newPage()
        await options.goto(`chrome-extension://${extensionId}/options.html`)
        await expect(options.getByRole('button', { name: 'Providers', exact: true })).toBeVisible()
        await options.evaluate(async () => { await chrome.runtime.sendMessage({ version: 1, type: 'vocabulary.clear' }) })
        await page.getByRole('button', { name: 'Reveal answer', exact: true }).click()
        await expect(page.locator('#review-answer')).toContainText('This word was deleted')
        await page.getByRole('button', { name: 'Finish round', exact: true }).click()
        await expect(page.locator('.review-summary')).toContainText('0 reviewed · 1 skipped')
        await page.getByRole('button', { name: 'Review another round', exact: true }).click()
        await expect(page.locator('.review-summary')).toContainText('Your vocabulary is empty')
        await page.getByRole('button', { name: 'Back to vocabulary', exact: true }).click()
        await expect(page.locator('.vocabulary-item')).toHaveCount(0)
        expect(await savedCounts(page)).toEqual([])
        expect(server.requests).toHaveLength(0)
    })

    test('stops speech when starting a review, skipping a word, returning to the list or switching tabs', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-ok', language: 'en' })
        await context.addInitScript(() => {
            const terms: string[] = []
            class Utterance {
                constructor(public text: string) {}
            }
            const synthesis = {
                speaking: false,
                paused: false,
                getVoices: () => [{ voiceURI: 'stub-en', name: 'Stub English', lang: 'en-US', default: true, localService: true }],
                speak: (utterance: { text: string }) => { terms.push(utterance.text); synthesis.speaking = true },
                cancel: () => { synthesis.speaking = false },
                resume: () => undefined,
                addEventListener: () => undefined,
                removeEventListener: () => undefined,
            }
            Object.defineProperty(window, 'speechSynthesis', { value: synthesis, configurable: true })
            Object.defineProperty(window, 'SpeechSynthesisUtterance', { value: Utterance, configurable: true })
            Object.assign(window, { __reviewSpeechTerms: terms })
        })
        const page = await openPanel(context, extensionId)
        const isSpeaking = () => page.evaluate(() => window.speechSynthesis.speaking)
        await saveWords(page, 2)
        await page.getByRole('button', { name: 'Vocabulary', exact: true }).click()
        await expect(page.locator('.vocabulary-item')).toHaveCount(2)
        await page.locator('.vocabulary-item').first().getByRole('button', { name: /^Listen to / }).click()
        await expect.poll(isSpeaking).toBe(true)
        await page.getByRole('button', { name: 'Start review', exact: true }).click()
        await expect.poll(isSpeaking).toBe(false)
        const review = page.getByRole('region', { name: 'Vocabulary review', exact: true })
        const first = await review.locator('#review-term').innerText()
        await review.getByRole('button', { name: 'Listen', exact: true }).click()
        await expect.poll(isSpeaking).toBe(true)
        expect(await page.evaluate(() => (window as unknown as { __reviewSpeechTerms: string[] }).__reviewSpeechTerms.at(-1))).toBe(first)
        await review.getByRole('button', { name: 'Skip', exact: true }).click()
        await expect.poll(isSpeaking).toBe(false)
        await expect(review.locator('#review-term')).not.toHaveText(first)
        await review.getByRole('button', { name: 'Listen', exact: true }).click()
        await expect.poll(isSpeaking).toBe(true)
        await review.getByRole('button', { name: 'Back to vocabulary', exact: true }).click()
        await expect.poll(isSpeaking).toBe(false)
        await page.getByRole('button', { name: 'Start review', exact: true }).click()
        await review.getByRole('button', { name: 'Listen', exact: true }).click()
        await expect.poll(isSpeaking).toBe(true)
        await page.getByRole('button', { name: 'Translate workspace', exact: true }).click()
        await expect.poll(isSpeaking).toBe(false)
        expect((await savedCounts(page)).every((item) => item.reviewCount === 0)).toBe(true)
        expect(server.requests).toHaveLength(0)
    })

    test('renders Chinese review copy and a saved answer in a narrow dark panel', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-ok', language: 'zh-CN', theme: 'dark' })
        const page = await context.newPage()
        await page.setViewportSize({ width: 320, height: 800 })
        await page.goto(`chrome-extension://${extensionId}/sidepanel.html`)
        await expect(page.getByRole('button', { name: '生词本', exact: true })).toBeVisible()
        await saveWords(page, 1)
        await page.getByRole('button', { name: '生词本', exact: true }).click()
        await page.getByRole('button', { name: '开始复习', exact: true }).click()
        await expect(page.locator('.vocabulary-review')).toContainText('第 1 / 1 个词')
        await expect(page.locator('#review-answer')).toBeHidden()
        await page.screenshot({ path: test.info().outputPath('review-hidden-dark-320.png'), fullPage: true })
        await page.getByRole('button', { name: '揭晓释义', exact: true }).click()
        await expect(page.locator('.vocabulary-review')).toContainText('已复习 1 次')
        await expect(page.locator('.ai-markdown strong')).toHaveText('word0')
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
        await page.screenshot({ path: test.info().outputPath('review-dark-320.png'), fullPage: true })
        await page.getByRole('button', { name: '完成本轮', exact: true }).click()
        await expect(page.locator('.review-summary')).toContainText('已复习 1 个 · 已跳过 0 个')
        expect(server.requests).toHaveLength(0)
    })
})
