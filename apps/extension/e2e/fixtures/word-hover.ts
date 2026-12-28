import type { HistoryItemV1, Settings, VocabularyItemV1 } from '@limid/contracts'
import type { BrowserContext, Locator, Page } from '@playwright/test'
import { card, expect } from './extension'
import type { TimerClock } from './timer-clock'

export const wordPopup = (page: Page): Locator => page.locator('.ai-word-popup')
export const quickWordResult = (page: Page): Locator => card(page).locator('.ai-card__result')
export async function configureWordHover(context: BrowserContext, extensionId: string, extra: { enabled?: boolean; markdown?: boolean } = {}): Promise<Page> {
    const options = context.pages().find(page => page.url() === `chrome-extension://${extensionId}/options.html`)!
    await options.evaluate(async extra => {
        const { settings }: { settings: Settings } = await chrome.storage.local.get('settings')
        settings.rendering = { markdown: extra.markdown ?? true, wordHover: extra.enabled ?? true, lookupAutomatically: false, readLookupAloud: false }
        settings.vocabulary = { dictionaryMode: false, autoCollect: false, highlight: false }
        settings.translation.targetLanguage = 'fr'
        settings.revision += 1
        await chrome.storage.local.set({ settings })
    }, extra)
    return options
}
export async function wordData(options: Page) {
    return options.evaluate(async () => {
        const history: { payload: { items: HistoryItemV1[] } } = await chrome.runtime.sendMessage({ version: 1, type: 'history.list', payload: { limit: 100 } })
        const vocabulary: { payload: { items: VocabularyItemV1[] } } = await chrome.runtime.sendMessage({ version: 1, type: 'vocabulary.list', payload: { limit: 100 } })
        return { history: history.payload.items, vocabulary: vocabulary.payload.items, session: await chrome.storage.session.get(null) }
    })
}
export async function openWordPanel(context: BrowserContext, extensionId: string): Promise<Page> {
    const page = await context.newPage(); await page.goto(`chrome-extension://${extensionId}/sidepanel.html`)
    await expect(page.locator('#workbench-input')).toBeEnabled(); return page
}
export async function translateWordParent(page: Page): Promise<void> {
    await page.getByRole('textbox', { name: 'Original' }).fill('Original parent passage with careful readers.')
    await page.getByRole('button', { name: 'Translate', exact: true }).click(); await expect(page.locator('main')).toHaveAttribute('data-status', 'completed')
    const result = page.locator('.translation-result')
    await expect(page.getByRole('button', { name: 'Look up a word', exact: true })).toHaveCount(0)
    await expect(result.locator('[data-ai-word-text]').first()).toBeVisible()
    if (await result.locator('.ai-math').count()) await expect(result.locator('.ai-math').first()).toHaveAttribute('data-enhanced', 'math')
}
export async function wordPoint(root: Locator, term: string, occurrence = 0, leafText: string | RegExp = term): Promise<{ x: number; y: number }> {
    await expect(root).toHaveAttribute('data-ai-word-ready', '')
    const leaf = root.locator('[data-ai-word-text]').filter({ hasText: leafText }).first()
    await leaf.scrollIntoViewIfNeeded()
    const geometry = await leaf.evaluate(async (element, { term, occurrence }) => {
        // Native scroll events precede the second frame. A fresh mouse intent starts after that dismissal.
        await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
        const node = element.firstChild!
        const text = node.textContent!
        let start = -1
        for (let index = 0; index <= occurrence; index++) start = text.indexOf(term, start + 1)
        if (start < 0) throw new Error('No word at this occurrence')
        const range = document.createRange(); range.setStart(node, start); range.setEnd(node, start + term.length)
        const rect = [...range.getClientRects()].find(rect => rect.width > 0)!
        const bounds = element.getBoundingClientRect()
        return { x: rect.left + Math.min(rect.width / 2, 8), y: rect.top + rect.height / 2, bounds: { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height } }
    }, { term, occurrence })
    const box = await leaf.boundingBox()
    if (!box) throw new Error('No painted word geometry')
    return { x: box.x + (geometry.x - geometry.bounds.x) * box.width / geometry.bounds.width, y: box.y + (geometry.y - geometry.bounds.y) * box.height / geometry.bounds.height }
}
export async function hoverWord(page: Page, root: Locator, term = 'careful', clock?: TimerClock): Promise<void> { const point = await wordPoint(root, term); await page.mouse.move(point.x, point.y); await clock?.runFor(300); await expect(wordPopup(page)).toBeVisible() }
