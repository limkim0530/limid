import { SPEAKER_PATH, STAR_PATH, STOP_PATH } from '../../src/ui/icon-paths'
import { card, expect, test } from '../fixtures/extension'
import { pageSpeech, recordContentSpeech, recordPageSpeech } from '../fixtures/inline-speech'
import { chooseQuickSource } from '../fixtures/navigation'
import { quickLookupWorld } from '../fixtures/quick-contextual-lookup'
import { configureWordHover, hoverWord, openWordPanel, quickWordResult, translateWordParent, wordData, wordPoint, wordPopup } from '../fixtures/word-hover'
import { wordRequest } from '../fixtures/word-hover-server'
import { timerClock, workerTimerClock } from '../fixtures/timer-clock'

const disableCaret = (): void => {
    Object.defineProperty(Document.prototype, 'caretPositionFromPoint', { value: undefined, configurable: true })
    Object.defineProperty(Document.prototype, 'caretRangeFromPoint', { value: undefined, configurable: true })
}
/** In a window this high the result has to scroll, and its last line is too close to the edge for a popup below it. */
const SHORT_WINDOW = { width: 1280, height: 630 }
test.describe('native result geometry and selection', () => {
    test('table word remains eligible at the viewport edge', async ({ configureProvider, context, extensionId }, testInfo) => {
        await configureProvider({ apiKey: 'sk-hover', language: 'en' }); await configureWordHover(context, extensionId)
        const page = await openWordPanel(context, extensionId); await page.setViewportSize(SHORT_WINDOW); await translateWordParent(page)
        const point = await wordPoint(page.locator('.translation-result'), 'lucid')
        const diagnostics = await page.evaluate(point => {
            const caret = document.caretPositionFromPoint(point.x, point.y)
            return { point, scroll: scrollY, hit: document.elementFromPoint(point.x, point.y)?.outerHTML.slice(0, 300), caret: caret ? { text: caret.offsetNode.textContent?.slice(0, 100), offset: caret.offset } : null }
        }, point)
        const clock = await timerClock(page, extensionId, { delays: [300, 180], frames: true })
        await page.mouse.move(point.x, point.y); await clock.runFor(300)
        await expect(wordPopup(page)).toContainText('attentive and thoughtful')
        const box = await wordPopup(page).boundingBox()
        const bottom = box!.y + box!.height
        expect(bottom).toBeLessThan(point.y)
        await page.mouse.move(point.x, bottom + 1)
        await clock.runFor(350)
        await expect(wordPopup(page)).toBeVisible()
        await wordPopup(page).locator('h3').hover()
        await clock.dispose()
        await page.screenshot({ path: testInfo.outputPath('table-edge.png') })
        await testInfo.attach('table-edge-geometry', { body: JSON.stringify(diagnostics), contentType: 'application/json' })
        await expect(wordPopup(page)).toContainText('attentive and thoughtful')
    })
    for (const surface of ['Panel', 'Quick'] as const) test(`${surface} bounded Range fallback locates wrapped Unicode/RTL words without changing Text`, async ({ configureProvider, context, extensionId, openFixturePage, server }) => {
        await configureProvider({ apiKey: 'sk-hover', language: 'en', quickCard: { startPinned: true } }); await configureWordHover(context, extensionId)
        const page = surface === 'Panel' ? await openWordPanel(context, extensionId) : await openFixturePage('card')
        if (surface === 'Panel') await translateWordParent(page)
        else { await chooseQuickSource(page, '#para'); await expect(card(page)).toHaveAttribute('data-status', 'completed') }
        const result = surface === 'Panel' ? page.locator('.translation-result') : quickWordResult(page)
        const world = surface === 'Quick' ? await quickLookupWorld(page, extensionId) : undefined
        if (world) await world.evaluate(`(${disableCaret.toString()})()`); else await page.evaluate(disableCaret)
        const before = await result.locator('[data-ai-word-text]').allTextContents()
        for (const term of ['careful', 'العربية', '𐐀𐐁', 'école']) {
            await hoverWord(page, result, term); await expect(wordPopup(page)).toContainText('attentive and thoughtful'); expect(wordRequest(server.requests.at(-1)!)).toEqual({ mode: 'preview', term }); await page.keyboard.press('Escape')
        }
        expect(await result.locator('[data-ai-word-text]').allTextContents()).toEqual(before); expect(server.requests).toHaveLength(5); await world?.dispose()
    })
    test('formatted half words, links/images, code, Math, original text and drag/modifier selection do not query', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-hover', language: 'en' }); await configureWordHover(context, extensionId)
        const page = await openWordPanel(context, extensionId); await translateWordParent(page); const result = page.locator('.translation-result')
        for (const term of ['Reliable', 'Curious', 'Useful', 'lucid']) {
            await hoverWord(page, result, term); await expect(wordPopup(page)).toContainText('attentive and thoughtful')
            await page.keyboard.press('Escape')
        }
        const requests = server.requests.length
        const clock = await timerClock(page, extensionId, { delays: [300, 180], frames: true })
        for (const [term, leafText] of [['co', / co$/], ['op', /^op$/], ['erate', /^erate/]] as const) { const point = await wordPoint(result, term, 0, leafText); await page.mouse.move(point.x, point.y); await clock.runFor(450); await expect(wordPopup(page)).toHaveCount(0) }
        expect(await result.locator('a [data-ai-word-text],code [data-ai-word-text],pre [data-ai-word-text],.ai-math [data-ai-word-text]').count()).toBe(0)
        for (const element of [result.locator('a').first(), result.locator('a').last(), result.locator('code').first(), result.locator('.ai-math').first()]) { await element.hover(); await clock.runFor(350); await expect(wordPopup(page)).toHaveCount(0) }
        await page.locator('#workbench-input').hover(); await clock.runFor(350); expect(server.requests).toHaveLength(requests)
        const point = await wordPoint(result, 'careful'); await page.keyboard.down('Control'); await page.mouse.click(point.x, point.y); await page.keyboard.up('Control'); expect(server.requests).toHaveLength(requests)
        await page.mouse.move(point.x - 3, point.y); await page.mouse.down(); await page.mouse.move(point.x + 45, point.y, { steps: 10 }); await page.mouse.up(); await clock.runFor(350); expect(server.requests).toHaveLength(requests); await expect(page.getByRole('textbox', { name: 'Original' })).not.toHaveValue('careful')
        await clock.dispose()
    })
    test('hover threshold, card gap, leave timeout, repeated location/cache, and viewport dismissal require new pointer intent', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-hover', language: 'en' }); await configureWordHover(context, extensionId)
        const page = await openWordPanel(context, extensionId); await page.setViewportSize(SHORT_WINDOW); await translateWordParent(page); const result = page.locator('.translation-result'), point = await wordPoint(result, 'careful')
        const clock = await timerClock(page, extensionId, { delays: [300, 180], frames: true })
        await page.mouse.move(point.x, point.y); await clock.runFor(100); await page.mouse.move(1, 1); await clock.runFor(350); expect(server.requests).toHaveLength(1)
        await hoverWord(page, result, 'careful', clock); await expect(wordPopup(page)).toContainText('attentive and thoughtful'); const popup = await wordPopup(page).boundingBox(); await page.mouse.move(popup!.x + 20, popup!.y + 12, { steps: 3 }); await clock.runFor(220); await expect(wordPopup(page)).toBeVisible()
        await page.mouse.move(1, 1); await clock.runFor(179); await expect(wordPopup(page)).toBeVisible(); await clock.runFor(1); await expect(wordPopup(page)).toHaveCount(0); expect(server.requests).toHaveLength(2)
        await hoverWord(page, result, 'careful', clock); await expect(wordPopup(page)).toContainText('attentive and thoughtful')
        const scroller = page.locator('.result-panel')
        expect(await scroller.evaluate(node => { node.scrollTop += 40; return node.scrollTop })).toBe(40)
        await expect(wordPopup(page)).toHaveCount(0)
        await expect(result.locator('[data-ai-word-active]')).toHaveCount(0)
        await clock.runFor(450); expect(server.requests).toHaveLength(2)
        await scroller.evaluate(node => { node.scrollTop = 0 })
        await hoverWord(page, result, 'careful', clock); await expect(wordPopup(page)).toContainText('attentive and thoughtful')
        await page.setViewportSize({ width: 960, height: 720 }); await expect(wordPopup(page)).toHaveCount(0); await clock.runFor(450); expect(server.requests).toHaveLength(2)
        await clock.dispose()
    })
})

function activeRanges() {
    return [...CSS.highlights].filter(([name]) => name.startsWith('ai-word-')).flatMap(([name, mark]) =>
        [...mark].map(range => {
            const leaf = range.startContainer.parentElement!
            const paint = getComputedStyle(leaf, '::highlight(' + name + ')')
            return { start: range.startOffset, end: range.endOffset, color: paint.color, line: paint.textDecorationLine, cursor: getComputedStyle(leaf).cursor }
        }))
}

for (const surface of ['Panel', 'Quick'] as const) {
    test(`${surface} keeps the preview when crossing a neighbour and pausing in the gap`, async ({ configureProvider, context, extensionId, openFixturePage, server }, info) => {
        await configureProvider({ apiKey: 'sk-hover-repeat', language: 'en', theme: 'dark', quickCard: { startPinned: true } })
        await configureWordHover(context, extensionId)
        const page = surface === 'Panel' ? await openWordPanel(context, extensionId) : await openFixturePage('card')
        if (surface === 'Panel') await translateWordParent(page)
        else { await chooseQuickSource(page, '#para'); await expect(card(page)).toHaveAttribute('data-status', 'completed') }
        const result = surface === 'Panel' ? page.locator('.translation-result') : quickWordResult(page)
        const start = await wordPoint(result, 'careful'), neighbour = await wordPoint(result, 'readers')
        const space = await wordPoint(result, ' ', 0, 'careful')
        const popup = wordPopup(page)
        const clock = await timerClock(page, extensionId, { delays: [300, 180], frames: true })
        try {
            await page.mouse.move(start.x, start.y); await clock.runFor(300)
            await expect(popup).toContainText('attentive and thoughtful')
            const box = await popup.boundingBox()
            const line = await result.locator('[data-ai-word-active]').evaluate(element => {
                const range = document.createRange()
                range.selectNodeContents(element)
                return range.getBoundingClientRect().bottom
            })
            expect(box!.y - line).toBeCloseTo(3, 1)
            await page.mouse.move(space.x, space.y + 5)
            await clock.runFor(350)
            await expect(result.locator('[data-ai-word-active]')).toHaveCount(0)
            await expect(popup.locator('h3')).toHaveText('careful')
            await page.mouse.move(neighbour.x, neighbour.y + 6)
            await clock.runFor(299)
            await expect(popup.locator('h3')).toHaveText('careful')
            await page.mouse.move(neighbour.x + 8, box!.y - 1)
            await clock.runFor(350)
            await expect(popup.locator('h3')).toHaveText('careful')
            await popup.getByRole('button', { name: 'Save word' }).click()
            await popup.locator('h3').hover()
            const saved = popup.getByRole('button', { name: 'Remove word' })
            await expect(saved).toBeEnabled()
            await expect(saved).toHaveAttribute('aria-pressed', 'true')
            await expect(saved).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
            await expect(saved).toHaveCSS('color', 'rgb(122, 174, 255)')
            await page.screenshot({ path: info.outputPath('dark-saved.png') })
            expect(server.requests).toHaveLength(2)
            await page.mouse.move(start.x, start.y); await clock.runFor(1)
            await page.mouse.move(neighbour.x, neighbour.y + 6); await clock.runFor(299)
            await expect(popup.locator('h3')).toHaveText('careful')
            await clock.runFor(1)
            await expect(popup.locator('h3')).toHaveText('readers')
            await expect(popup).toContainText('attentive and thoughtful')
            expect(wordRequest(server.requests.at(-1)!)).toEqual({ mode: 'preview', term: 'readers' })
        } finally { await clock.dispose() }
    })

    test(`${surface} paints only the current occurrence, crosses to controls and preserves drag copy`, async ({ configureProvider, context, extensionId, openFixturePage, server }, info) => {
        await configureProvider({ apiKey: 'sk-hover-repeat', language: 'en', theme: 'light', quickCard: { startPinned: true } })
        const options = await configureWordHover(context, extensionId)
        if (surface === 'Panel') await recordPageSpeech(context)
        const page = surface === 'Panel' ? await openWordPanel(context, extensionId) : await openFixturePage('card')
        const speech = surface === 'Quick' ? await recordContentSpeech(context, page, extensionId) : undefined
        const calls = () => speech ? speech.calls() : pageSpeech(page)
        if (surface === 'Panel') await translateWordParent(page)
        else { await chooseQuickSource(page, '#para'); await expect(card(page)).toHaveAttribute('data-status', 'completed') }
        const result = surface === 'Panel' ? page.locator('.translation-result') : quickWordResult(page)
        const first = await wordPoint(result, 'careful'), next = await wordPoint(result, 'careful', 1), dot = await wordPoint(result, '.')
        const world = surface === 'Quick' ? await quickLookupWorld(page, extensionId) : undefined
        const ranges = () => world ? world.evaluate(`(${activeRanges.toString()})()`) : page.evaluate(activeRanges)
        const clock = await timerClock(page, extensionId, { delays: [300, 180], frames: true })
        const popup = wordPopup(page)
        try {
            await page.mouse.move(dot.x, dot.y); await clock.runFor(300); expect(await ranges()).toEqual([])
            await page.mouse.move(first.x, first.y); await clock.runFor(299)
            const style = { cursor: 'pointer', line: 'underline', color: 'rgb(37, 99, 235)' }
            expect(await ranges()).toEqual([{ start: 0, end: 7, ...style }])
            await page.mouse.move(next.x, next.y); await clock.runFor(298)
            await page.mouse.move(next.x + 1, next.y); await clock.runFor(1)
            expect(await ranges()).toEqual([{ start: 16, end: 23, ...style }])
            await expect(popup).toHaveCount(0); expect(server.requests).toHaveLength(1)
            await clock.runFor(1)
            await expect(popup).toContainText('attentive and thoughtful')
            await expect(popup.locator('input,form')).toHaveCount(0)
            const { pressed, hovered, savedHovered } = await popup.evaluate(element => {
                const probe = document.createElement('span')
                element.append(probe)
                const mix = (percent: number) => {
                    probe.style.backgroundColor = `color-mix(in srgb, #2563eb ${percent}%, white)`
                    return getComputedStyle(probe).backgroundColor
                }
                const colors = { pressed: 'rgb(236, 242, 254)', hovered: mix(14) }
                probe.style.backgroundColor = 'color-mix(in srgb, #2563eb 9%, transparent)'
                const savedHovered = getComputedStyle(probe).backgroundColor
                probe.remove()
                return { ...colors, savedHovered }
            })
            if (surface === 'Quick') await expect(card(page).locator('.ai-card__pin')).toHaveCSS('background-color', pressed)
            await page.screenshot({ path: info.outputPath('repeat.png') })
            const save = popup.getByRole('button', { name: 'Save word' })
            const star = save.locator('svg path')
            await expect(star).toHaveAttribute('d', STAR_PATH)
            await expect(star).toHaveCSS('stroke-width', '1.5px')
            await expect(star).toHaveCSS('fill', 'none')
            await save.hover(); await clock.runFor(180)
            expect(await ranges()).toEqual([])
            await save.click()
            const saved = popup.getByRole('button', { name: 'Remove word', exact: true })
            await expect(saved).toHaveAttribute('aria-pressed', 'true')
            await expect(saved).toHaveCSS('opacity', '1')
            await expect(saved).toHaveCSS('background-color', savedHovered)
            await expect(saved.locator('svg path')).toHaveAttribute('d', STAR_PATH)
            await expect(saved.locator('svg path')).toHaveCSS('fill', 'rgb(29, 78, 216)')
            expect((await wordData(options)).vocabulary[0]?.term).toBe('careful')
            const pronounce = popup.getByRole('button', { name: 'Pronounce', exact: true })
            await pronounce.click()
            const stop = popup.getByRole('button', { name: 'Stop', exact: true })
            await expect(stop).toHaveAttribute('aria-pressed', 'true')
            await expect(stop).toHaveCSS('background-color', hovered)
            // As in the card and the side panel, a saved word is a filled star without a background.
            await expect(saved).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
            await expect(saved.locator('svg path')).toHaveCSS('fill', style.color)
            await expect(stop).toHaveCSS('border-top-color', 'rgba(0, 0, 0, 0)')
            await expect(stop.locator('svg path')).toHaveAttribute('d', STOP_PATH)
            await expect(stop.locator('svg path')).toHaveCSS('stroke-width', '1.5px')
            await expect(stop.locator('svg path')).toHaveCSS('fill', 'none')
            expect((await calls())[0]).toMatchObject({ text: 'careful', cancelled: false })
            await popup.locator('h3').hover()
            await expect(stop).toHaveCSS('background-color', pressed)
            await page.screenshot({ path: info.outputPath('saved-playing.png') })
            await stop.click()
            await expect(pronounce.locator('svg path')).toHaveAttribute('d', SPEAKER_PATH)
            expect((await calls())[0]?.cancelled).toBe(true)
            await expect(saved).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
            await saved.click()
            await expect(save).toHaveAttribute('aria-pressed', 'false')
            await popup.locator('h3').hover()
            await expect(pronounce).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
            await expect(save).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
            await expect(star).toHaveCSS('fill', 'none')
            expect((await wordData(options)).vocabulary).toHaveLength(0)
            await page.mouse.move(1, 1); await clock.runFor(179); await expect(popup).toBeVisible()
            await clock.runFor(1); await expect(popup).toHaveCount(0)
            await page.mouse.move(first.x, first.y); await clock.runFor(300)
            await expect(popup).toContainText('attentive and thoughtful')
            await expect(save).toBeEnabled()
            await expect(save).toHaveAttribute('aria-pressed', 'false')
            await popup.getByRole('button', { name: 'Open full definition' }).click()
            await expect(result.locator('.dictionary-term')).toHaveText('careful')
            const ui = surface === 'Panel' ? page : card(page)
            await ui.getByRole('button', { name: 'Back', exact: true }).click()
            await expect(result).toHaveText('careful readers careful.')
            const from = await wordPoint(result, 'careful'), to = await wordPoint(result, 'careful', 1)
            await page.mouse.move(from.x, from.y); await clock.runFor(1)
            await page.mouse.down(); await page.mouse.move(to.x, to.y, { steps: 8 }); await page.mouse.up()
            await clock.runFor(350); expect(await ranges()).toEqual([])
            await context.grantPermissions(['clipboard-read', 'clipboard-write'])
            await page.keyboard.press('Control+c')
            expect(await page.evaluate(() => navigator.clipboard.readText())).toContain('readers')
            expect(server.requests.map(wordRequest)).toEqual([{ mode: 'ordinary' }, { mode: 'preview', term: 'careful' }, { mode: 'details', term: 'careful' }])
        } finally { await speech?.dispose(); await world?.dispose(); await clock.dispose() }
    })

    for (const held of [false, true]) test(`${surface} click cancels ${held ? 'in-flight' : 'pending'} preview and sends one details request`, async ({ configureProvider, context, extensionId, openFixturePage, server, serviceWorker }) => {
        await configureProvider({ apiKey: 'sk-hover', language: 'en', quickCard: { startPinned: true } })
        await configureWordHover(context, extensionId)
        const page = surface === 'Panel' ? await openWordPanel(context, extensionId) : await openFixturePage('card')
        if (surface === 'Panel') await translateWordParent(page)
        else { await chooseQuickSource(page, '#para'); await expect(card(page)).toHaveAttribute('data-status', 'completed') }
        const result = surface === 'Panel' ? page.locator('.translation-result') : quickWordResult(page)
        const point = await wordPoint(result, 'careful'), original = await result.textContent()
        const worker = await workerTimerClock(serviceWorker, [15_000, 20_000])
        const clock = await timerClock(page, extensionId, { delays: [300, 180, 25_000], frames: true })
        const release = held ? server.holdNextStream() : undefined
        try {
            await page.mouse.move(point.x, point.y); await clock.runFor(299)
            await expect(result.locator('[data-ai-word-active]')).toHaveCount(1)
            expect(server.requests).toHaveLength(1)
            if (held) {
                await clock.runFor(1); await expect(wordPopup(page)).toContainText('Loading')
                await expect.poll(() => server.requests.length).toBe(2)
            }
            await page.mouse.click(point.x, point.y)
            if (held) await expect.poll(() => server.requests[1]?.aborted).toBe(true)
            release?.()
            await expect(result.locator('.dictionary-term')).toHaveText('careful')
            await worker.runFor(20_000); await clock.runFor(25_000)
            await expect(wordPopup(page)).toHaveCount(0); await expect(result.locator('[data-ai-word-active]')).toHaveCount(0)
            await (surface === 'Panel' ? page : card(page)).getByRole('button', { name: 'Back', exact: true }).click()
            await expect(result).toHaveText(original!)
            expect(server.requests.map(wordRequest)).toEqual([{ mode: 'ordinary' }, ...(held ? [{ mode: 'preview', term: 'careful' }] : []), { mode: 'details', term: 'careful' }])
        } finally { release?.(); await clock.dispose(); await worker.dispose() }
    })
}
