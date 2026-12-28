import { card, expect, test } from '../fixtures/extension'
import { chooseQuickSource } from '../fixtures/navigation'
import { quickLookupWorld } from '../fixtures/quick-contextual-lookup'
import { configureWordHover, openWordPanel, quickWordResult, wordData, wordPoint, wordPopup } from '../fixtures/word-hover'
import { wordCapacityOutput } from '../fixtures/word-hover-server'
import { timerClock } from '../fixtures/timer-clock'

const disableCaret = (): void => {
    Object.defineProperty(Document.prototype, 'caretPositionFromPoint', { value: undefined, configurable: true })
    Object.defineProperty(Document.prototype, 'caretRangeFromPoint', { value: undefined, configurable: true })
}

test.describe('bounded automatic lookup without manual lookup', () => {
    for (const surface of ['Panel', 'Quick'] as const) for (const kind of ['large', 'leaf', 'rects', 'cut'] as const) test(`${surface} ${kind} result keeps its raw text without automatic queries`, async ({ configureProvider, context, extensionId, openFixturePage, server }) => {
        await configureProvider({ apiKey: 'sk-hover-' + kind, language: 'en', quickCard: { startPinned: true } })
        const options = await configureWordHover(context, extensionId, { markdown: false })
        const page = surface === 'Panel' ? await openWordPanel(context, extensionId) : await openFixturePage('card')
        if (surface === 'Panel') {
            await page.getByRole('textbox', { name: 'Original' }).fill('Original passage for bounded word lookup.')
            await page.getByRole('button', { name: 'Translate', exact: true }).click(); await expect(page.locator('main')).toHaveAttribute('data-status', 'completed')
        } else { await chooseQuickSource(page, '#para'); await expect(card(page)).toHaveAttribute('data-status', 'completed') }
        const result = surface === 'Panel' ? page.locator('.translation-result') : quickWordResult(page)
        const before = await wordData(options), raw = wordCapacityOutput(kind)
        expect(before.history[0]?.result).toBe(raw)
        if (kind === 'cut') expect(before.history[0]?.resultTruncated).toBe(true)
        const clock = await timerClock(page, extensionId, { delays: [300, 180], frames: true })
        if (kind === 'large' || kind === 'cut') {
            await expect(result.locator('[data-ai-word-text]')).toHaveCount(0)
            await result.locator('.plain').hover(); await clock.runFor(400)
        } else {
            const world = surface === 'Quick' ? await quickLookupWorld(page, extensionId) : undefined
            try {
                if (world) await world.evaluate(`(${disableCaret.toString()})()`); else await page.evaluate(disableCaret)
                await result.locator('[data-ai-word-text]').evaluate(element => element.scrollIntoView({ block: 'start' }))
                const point = await wordPoint(result, 'careful'); await page.mouse.move(point.x, point.y); await clock.runFor(400)
            } finally { await world?.dispose() }
        }
        await expect(wordPopup(page)).toHaveCount(0); expect(server.requests).toHaveLength(1)
        await expect(page.getByRole('button', { name: 'Look up a word', exact: true })).toHaveCount(0)
        await expect(result.locator('[data-ai-word-active]')).toHaveCount(0)
        expect((await wordData(options)).history).toEqual(before.history); expect((await wordData(options)).vocabulary).toEqual(before.vocabulary)
        await clock.dispose()
    })
    test('a streaming parent never loads automatic word interaction or replays the old mouse intent on completion', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-hover', language: 'en' }); await configureWordHover(context, extensionId)
        const page = await openWordPanel(context, extensionId), release = server.holdNextStream()
        const clock = await timerClock(page, extensionId, { delays: [300, 180], frames: true })
        await page.getByRole('textbox', { name: 'Original' }).fill('Original streaming passage.')
        await page.getByRole('button', { name: 'Translate', exact: true }).click(); await expect(page.locator('main')).toHaveAttribute('data-status', 'streaming')
        await expect(page.locator('[data-ai-word-text]')).toHaveCount(0); await expect(page.getByRole('button', { name: 'Look up a word', exact: true })).toHaveCount(0)
        await page.locator('.translation-result').hover(); await clock.runFor(400); expect(server.requests).toHaveLength(1)
        release(); await expect(page.locator('main')).toHaveAttribute('data-status', 'completed'); await clock.runFor(400)
        await expect(wordPopup(page)).toHaveCount(0); expect(server.requests).toHaveLength(1)
        await clock.dispose()
    })
})
