import { test, expect } from '../fixtures/extension'
import { showRecordDetails } from '../fixtures/panel-records'
import type { HistoryItemV1 } from '@limid/contracts'
import type { Locator } from '@playwright/test'

const longTerm = '长期积累的词汇需要通过完整语境反复复习，保留首行的清晰关联。'.repeat(2) + ' A long English vocabulary term.'
const variants = [
    { language: 'en', theme: 'light', fontSize: 'default', density: 'comfortable', width: 1024 },
    { language: 'en', theme: 'dark', fontSize: 'large', density: 'compact', width: 320 },
    { language: 'zh-CN', theme: 'light', fontSize: 'large', density: 'comfortable', width: 320 },
    { language: 'zh-CN', theme: 'dark', fontSize: 'default', density: 'compact', width: 1024 },
] as const

async function recordAlignment(row: Locator) {
    return row.evaluate(element => {
        const title = element.querySelector<HTMLElement>('.history-text, .vocabulary-term')!
        const box = title.getBoundingClientRect(), line = Number.parseFloat(getComputedStyle(title).lineHeight)
        const icons = [...element.querySelectorAll('.record-row .ui-icon')].map(icon => {
            const rect = icon.getBoundingClientRect()
            return { center: rect.y + rect.height / 2, width: rect.width, height: rect.height }
        })
        const buttons = [...element.querySelectorAll('.record-row button')].map(button => button.getBoundingClientRect().height)
        const range = document.createRange(); range.selectNodeContents(title)
        const firstText = [...range.getClientRects()].find(rect => rect.width > 0 && rect.height > 0)!
        return { firstCenter: box.y + line / 2, textCenter: firstText.y + firstText.height / 2, top: box.top, height: box.height, line, icons, buttons }
    })
}

for (const variant of variants) {
    test(`sidebar first-line alignment and padded navigation ${variant.language}/${variant.theme}/${variant.fontSize}/${variant.density}/${variant.width}`, async ({ configureProvider, context, extensionId, server }, info) => {
        await configureProvider({ apiKey: 'sk-ok', ...variant })
        const page = await context.newPage()
        await page.setViewportSize({ width: variant.width, height: 780 })
        await page.goto(`chrome-extension://${extensionId}/options.html`)
        await page.evaluate(async longTerm => {
            const items: HistoryItemV1[] = ['bank', longTerm].map((text, index) => ({ schemaVersion: 1, outputRenderingFormat: 'inherit', id: `test-layout-${index}`, dedupeKey: String(index + 1).repeat(64), createdAt: 1, updatedAt: index + 2,
                text, result: 'A complete saved translation.', actionId: 'translate', actionName: 'Translate', providerId: 'e2e', providerName: 'E2E provider', modelId: 'gpt-4o-mini', sourceLanguage: 'en', targetLanguage: 'zh-Hans', surface: 'workbench', favorite: false }))
            const history: { type: string } = await chrome.runtime.sendMessage({ version: 1, type: 'history.import', payload: { items } })
            if (history?.type !== 'history.imported') throw new Error('Could not seed current history')
            for (const term of ['bank', longTerm]) {
                const vocabulary: { type: string } = await chrome.runtime.sendMessage({ version: 1, type: 'vocabulary.collect', payload: { term, description: 'A saved explanation with its full original content.', sourceLanguage: 'en', targetLanguage: 'zh-Hans' } })
                if (vocabulary?.type !== 'vocabulary.item') throw new Error('Could not seed current vocabulary')
            }
        }, longTerm)
        await page.goto(`chrome-extension://${extensionId}/sidepanel.html`)
        await expect(page.locator('#workbench-input')).toBeVisible()
        const tabs = page.locator('.workspace-tabs button')
        await expect(tabs).toHaveCount(3)
        const tabMetrics = await tabs.evaluateAll(buttons => buttons.map(button => {
            const rect = button.getBoundingClientRect(), style = getComputedStyle(button)
            const range = document.createRange(); range.selectNodeContents(button)
            const text = range.getBoundingClientRect()
            return { text: button.textContent, left: rect.left, right: rect.right, width: rect.width, padding: Number.parseFloat(style.paddingInlineStart), leftSpace: text.left - rect.left, rightSpace: rect.right - text.right }
        }))
        for (const tab of tabMetrics) {
            expect(tab.left).toBeGreaterThanOrEqual(0)
            expect(tab.right).toBeLessThanOrEqual(variant.width)
            expect(tab.padding).toBeGreaterThanOrEqual(5)
            expect(tab.leftSpace).toBeGreaterThanOrEqual(tab.padding - 0.5)
            expect(tab.rightSpace).toBeGreaterThanOrEqual(tab.padding - 0.5)
        }
        await tabs.nth(1).hover()
        expect(await tabs.nth(1).evaluate(button => getComputedStyle(button).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)')
        await tabs.nth(1).focus()
        await page.keyboard.press('Enter')
        await expect(tabs.nth(1)).toHaveAttribute('aria-current', 'page')
        await expect(tabs.nth(1)).toBeFocused()
        expect(await tabs.nth(1).evaluate(button => getComputedStyle(button).outlineStyle)).not.toBe('none')
        const selected = await tabs.evaluateAll(buttons => buttons.map(button => ({ left: button.getBoundingClientRect().left, width: button.getBoundingClientRect().width })))
        selected.forEach((tab, index) => { expect(tab.left).toBeCloseTo(tabMetrics[index]!.left, 2); expect(tab.width).toBeCloseTo(tabMetrics[index]!.width, 2) })
        const alignments = []
        for (const kind of ['history', 'vocabulary'] as const) {
            await tabs.nth(kind === 'history' ? 1 : 2).click()
            await expect(page.locator('.record-panel')).toHaveAttribute('aria-busy', 'false')
            await expect(page.locator('.record-item')).toHaveCount(2)
            for (const term of ['bank', longTerm]) {
                const row = page.locator('.record-item').filter({ has: page.locator('.history-text, .vocabulary-term').filter({ hasText: term }) })
                await showRecordDetails(row)
                const metrics = await recordAlignment(row)
                expect(metrics.line % 1).not.toBe(0)
                expect(metrics.icons.length).toBeGreaterThanOrEqual(2)
                for (const icon of metrics.icons) expect(Math.abs(icon.center - metrics.firstCenter)).toBeLessThanOrEqual(0.75)
                for (const height of metrics.buttons) expect(height).toBeGreaterThanOrEqual(28)
                expect(Math.abs(metrics.textCenter - metrics.firstCenter)).toBeLessThanOrEqual(2)
                if (term === longTerm) {
                    expect(metrics.height).toBeGreaterThan(metrics.line * 1.5)
                    expect(metrics.icons[0]!.center).toBeLessThan(metrics.top + metrics.line)
                }
                alignments.push({ kind, term, ...metrics })
                await page.screenshot({ path: info.outputPath(kind + '-' + (term === 'bank' ? 'single' : 'multi') + '.png') })
                await row.locator('.record-disclosure').focus(); await page.keyboard.press('Space')
                await expect(row.locator('.record-disclosure')).toHaveAttribute('aria-expanded', 'false')
                await expect(row.locator('.record-disclosure')).toBeFocused()
            }
        }
        await page.locator('.generation-trigger').click()
        await expect(page.locator('.vocabulary-generation')).toHaveAttribute('aria-busy', 'false')
        const words = page.locator('.generation-word')
        await expect(words).toHaveCount(2)
        const generation = await words.evaluateAll(labels => labels.map(label => {
            const input = label.querySelector('input')!.getBoundingClientRect(), term = label.querySelector<HTMLElement>('.generation-term')!, title = term.getBoundingClientRect(), line = Number.parseFloat(getComputedStyle(term).lineHeight)
            const count = label.querySelector('.hint')!.getBoundingClientRect(), bounds = label.getBoundingClientRect()
            return { text: term.textContent, center: input.y + input.height / 2, firstCenter: title.y + line / 2, height: title.height, line, count: { left: count.left, right: count.right, bottom: count.bottom }, bounds: { left: bounds.left, right: bounds.right, bottom: bounds.bottom } }
        }))
        for (const word of generation) {
            expect(Math.abs(word.center - word.firstCenter)).toBeLessThanOrEqual(0.75)
            expect(word.count.left).toBeGreaterThanOrEqual(word.bounds.left)
            expect(word.count.right).toBeLessThanOrEqual(word.bounds.right + 0.5)
            expect(word.count.bottom).toBeLessThanOrEqual(word.bounds.bottom + 0.5)
        }
        expect(generation.find(word => word.text === longTerm)!.height).toBeGreaterThan(generation[0]!.line * 1.5)
        const checks = page.locator('.generation-word input')
        await expect(page.locator('.generation-word input:checked')).toHaveCount(2)
        await checks.first().focus(); await page.keyboard.press('Space')
        await expect(page.locator('.generation-word input:checked')).toHaveCount(1)
        await words.first().locator('.generation-term').click()
        await expect(page.locator('.generation-word input:checked')).toHaveCount(2)
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
        expect(server.requests).toHaveLength(0)
        await page.screenshot({ path: info.outputPath('generation.png') })
        await page.getByRole('button', { name: variant.language === 'en' ? 'Close preview' : '关闭预览', exact: true }).click()
        await page.locator('.review-entry').click()
        const reviewListen = page.locator('.review-word .record-icon-button')
        await expect(reviewListen).toBeVisible()
        expect((await reviewListen.boundingBox())!.height).toBeGreaterThanOrEqual(28)
        await reviewListen.focus()
        await expect(reviewListen).toBeFocused()
        await page.screenshot({ path: info.outputPath('review-control.png') })
        expect(server.requests).toHaveLength(0)
        await info.attach('first-line-and-tabs', { body: JSON.stringify({ variant, tabMetrics, alignments, generation }), contentType: 'application/json' })
    })
}
