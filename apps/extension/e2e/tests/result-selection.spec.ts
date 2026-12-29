import { keepPanelInTab, test as extensionTest, expect, card, resizeViewport, tabToControl } from '../fixtures/extension'
import { observeResultStarts, resultSurface, selectResultParagraph, dragResultText, firstResultParagraph, assertResultStart, nativeResultText, type ResultSurface } from '../fixtures/result-selection'
import { RESULT_SELECTION_SENTENCE, RESULT_SELECTION_CHINESE } from '../fixtures/result-selection-output'
import { hoverWord, wordData } from '../fixtures/word-hover'
import { expectSelectionBar } from '../fixtures/selection-bar'
import { lookupPreferences } from '../fixtures/automatic-contextual-lookup'

const test = extensionTest.extend<{ resultSurface: (surface: 'quick' | 'panel', options?: Parameters<typeof resultSurface>[5]) => Promise<ResultSurface> }>({
    resultSurface: async ({ context, serviceWorker, extensionId, server }, use) => {
        const clocks: ResultSurface['clock'][] = [], starts = await observeResultStarts(serviceWorker)
        try { await use(async (surface, options) => { const ui = await resultSurface(surface, context, extensionId, server, starts, options); clocks.push(ui.clock); return ui }) }
        finally { for (const clock of clocks.reverse()) await clock.dispose() }
    },
})

/** The card moves back into a narrower window a moment after the resize. Measure only once it is there. */
async function resizeResult({ page }: ResultSurface, surface: 'quick' | 'panel', size: { width: number; height: number }): Promise<void> {
    await resizeViewport(page, size)
    if (surface === 'quick') await expect.poll(() => card(page).evaluate(node => { const { left, right } = node.getBoundingClientRect(); return left >= 7.5 && right <= innerWidth - 7.5 })).toBe(true)
}

test('a manual Quick card adds and restores the selection row without taking space from either text', async ({ configureProvider, resultSurface, server }) => {
    await configureProvider({ apiKey: 'sk-result-selection', language: 'en' })
    const ui = await resultSurface('quick', { source: 'The bank handles currency and deposits. '.repeat(14).trim() })
    const { root, page } = ui
    await page.setViewportSize({ width: 1024, height: 1000 })
    const field = root.locator('.ai-card__lookup textarea')
    await root.locator('.ai-card__size').press('ArrowDown')
    const geometry = () => root.evaluate(node => {
        const height = (selector: string) => node.querySelector(selector)?.getBoundingClientRect().height ?? 0
        // The row sits right under a short result, so the room it leaves free below still belongs to the result.
        const spare = node.querySelector('.ai-card__tools')!.getBoundingClientRect().top - node.querySelector('.result-selection-slot')!.getBoundingClientRect().bottom
        return [node.getBoundingClientRect().height - height('.lookup-candidate-slot') - height('.result-selection-slot'), height('textarea'), height('.ai-card__reading') + spare]
            .map(value => Math.round(value * 10) / 10)
    })
    const before = await geometry()
    await field.focus()
    await page.keyboard.press('Control+Home')
    for (let i = 0; i < 3; i++) await page.keyboard.press('Shift+ArrowRight')
    await expectSelectionBar(root, 'Look up', 'The')
    await expect.poll(geometry).toEqual(before)
    await page.keyboard.press('Escape')
    await expect(root.locator('.selection-bar:visible')).toHaveCount(0)
    await expect.poll(geometry).toEqual(before)
    await selectResultParagraph(ui)
    await expect(ui.manual).toBeVisible()
    await expect.poll(geometry).toEqual(before)
    await page.keyboard.press('Escape')
    await expect(root.locator('.selection-bar:visible')).toHaveCount(0)
    await expect.poll(geometry).toEqual(before)
    expect(server.requests).toHaveLength(1)
})

for (const surface of ['quick', 'panel'] as const) test.describe(`${surface} selected result translation`, () => {
    for (const locale of ['zh-CN', 'en'] as const) test(`preview keeps descenders inside the line in ${locale}`, async ({ configureProvider, resultSurface }, info) => {
        const zh = locale === 'zh-CN'
        await configureProvider({ apiKey: 'sk-result-selection', language: locale, theme: zh ? 'light' : 'dark', fontSize: zh ? 'default' : 'large' })
        const ui = await resultSurface(surface, { source: 'Preview source', locale, markdown: false })
        await resizeResult(ui, surface, { width: zh ? 380 : 360, height: 820 })
        await ui.page.evaluate(() => { document.documentElement.style.width = `${innerWidth - .375}px` })
        if (surface === 'quick') {
            const gap = await ui.root.evaluate(node => node.querySelector('.ai-card__primary-actions button')!.getBoundingClientRect().top
                - node.querySelector('.ai-card__result')!.getBoundingClientRect().bottom)
            expect(gap).toBeCloseTo(4, 1)
            await ui.page.screenshot({ path: info.outputPath('reading.png') })
        }
        const phrase = 'Original 2D gpy'
        expect(await dragResultText(ui, firstResultParagraph(ui), 0, phrase.length)).toBe(phrase)
        await expectSelectionBar(ui.root, zh ? '翻译选中内容' : 'Translate selection', phrase, zh ? '取消选择' : 'Cancel selection')
        await ui.page.screenshot({ path: info.outputPath('preview.png') })
        for (const element of [firstResultParagraph(ui), ui.root.locator('.selection-preview:visible')]) {
            const space = await element.evaluate(node => {
                const range = document.createRange()
                range.selectNodeContents(node)
                const line = range.getClientRects()[0]!, rect = node.getBoundingClientRect()
                return { above: line.top - rect.top, below: rect.bottom - line.bottom }
            })
            expect(space.above).toBeGreaterThanOrEqual(0)
            expect(space.below).toBeGreaterThanOrEqual(1)
        }
    })

    for (const markdown of [false, true]) test(`long ${markdown ? 'Markdown' : 'plain'} selections stay visible without moving the text`, async ({ configureProvider, resultSurface, server }) => {
        await configureProvider({ apiKey: 'sk-result-selection', language: 'en', theme: 'dark', fontSize: 'large' })
        const ui = await resultSurface(surface, { source: 'Long source', markdown, automatic: true })
        await resizeResult(ui, surface, { width: 320, height: 820 })
        const scroller = ui.root.locator(surface === 'quick' ? '.ai-card__reading' : '.result-panel')
        await expect.poll(() => scroller.evaluate(node => node.scrollHeight / node.clientHeight)).toBeGreaterThan(3)
        for (const index of [0, 12, 24]) {
            // Measure one word inside the chosen paragraph. The native triple click supplies the selection.
            const point = await scroller.evaluate((node, index) => {
                const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT)
                const mark = `Passage ${index} 🌐`
                for (let text = walker.nextNode(); text; text = walker.nextNode()) {
                    const offset = text.textContent?.indexOf(mark) ?? -1
                    if (offset < 0) continue
                    const range = document.createRange()
                    range.setStart(text, offset); range.setEnd(text, offset + 1)
                    if (index) node.scrollTop += range.getBoundingClientRect().top - node.getBoundingClientRect().top - 24
                    const rect = range.getBoundingClientRect()
                    range.setEnd(text, offset + 'Passage 24'.length)
                    return { x: rect.left + 1, end: range.getBoundingClientRect().right - .1, y: rect.top + rect.height / 2, scroll: node.scrollTop }
                }
                throw new Error('Missing paragraph')
            }, index)
            // A Chromium triple click on the last paragraph reaches the following control.
            // Drag within the text for that case, keeping both endpoints inside the result.
            const selected = index === 24 ? 'Passage 24' : `Passage ${index} 🌐 ${RESULT_SELECTION_SENTENCE}`
            if (index === 24) {
                await ui.page.mouse.move(point.x, point.y); await ui.page.mouse.down()
                await ui.page.mouse.move(point.end, point.y, { steps: 5 }); await ui.page.mouse.up()
            } else await ui.page.mouse.click(point.x, point.y, { clickCount: 3 })
            await expect(ui.waiting).toBeVisible()
            expect(await nativeResultText(ui)).toBe(selected)
            await expectSelectionBar(ui.root, 'Translate selection', selected)
            expect(await scroller.evaluate(node => node.scrollTop)).toBe(point.scroll)
            await ui.clock.runFor(499)
            expect(await ui.starts()).toHaveLength(1)
            if (index === 24) {
                await ui.manual.click(); await assertResultStart(ui, selected)
                await expect(ui.root).toHaveAttribute('data-status', 'completed')
                await ui.clock.runFor(501)
                expect(await ui.starts()).toHaveLength(2); expect(server.requests).toHaveLength(2)
                await ui.back.click(); await expect(ui.body).toContainText('Passage 24')
            } else {
                if (!index) await ui.root.getByRole('button', { name: 'Cancel selection' }).click()
                else { await tabToControl(ui.page, ui.manual); await ui.page.keyboard.press('Escape') }
                await expect(ui.manual).toBeHidden(); await expect(ui.body).toBeFocused()
                expect(await nativeResultText(ui)).toBe('')
                await ui.clock.runFor(501)
                expect(await ui.starts()).toHaveLength(1); expect(server.requests).toHaveLength(1)
            }
        }
    })

    test('338 the selection row follows a short result and stays visible beside a long one', async ({ configureProvider, resultSurface }, info) => {
        await configureProvider({ apiKey: 'sk-result-selection', language: 'en' })
        const ui = await resultSurface(surface, { source: 'Plain source', markdown: false })
        // Leave far more height than two short paragraphs need.
        if (surface === 'quick') for (let i = 0; i < 12; i++) await ui.root.locator('.ai-card__size').press('ArrowDown')
        const scroller = ui.root.locator(surface === 'quick' ? '.ai-card__reading' : '.result-panel')
        const tools = ui.root.locator(surface === 'quick' ? '.ai-card__tools' : '.result-toolbar')
        const bar = ui.root.locator('.selection-bar:visible')
        const box = async (item: typeof bar) => (await item.boundingBox())!
        const before = { text: await box(ui.body), scroller: await box(scroller), tools: await box(tools) }
        expect(before.scroller.y + before.scroller.height - before.text.y - before.text.height).toBeGreaterThan(100)

        await dragResultText(ui, firstResultParagraph(ui), 0, 'A careful reader'.length)
        await expectSelectionBar(ui.root, 'Translate selection', 'A careful reader')
        const text = await box(ui.body), row = await box(bar)
        await ui.page.screenshot({ path: info.outputPath('short.png') })
        expect(text.y).toBeCloseTo(before.text.y, 0)
        const action = await box(ui.manual)
        expect(row.y).toBeGreaterThanOrEqual(text.y + text.height)
        expect(action.y - text.y - text.height).toBeGreaterThanOrEqual(4)
        expect(action.y - text.y - text.height).toBeLessThanOrEqual(16)
        if (surface === 'panel') expect((await box(tools)).y).toBeCloseTo(before.tools.y, 0)

        // The blank room below the row still belongs to no text: a press there only cancels, and nothing jumps.
        await ui.page.mouse.click(row.x + row.width / 2, row.y + row.height + 40)
        await expect(bar).toHaveCount(0)
        expect((await box(ui.body)).y).toBeCloseTo(before.text.y, 0)
        await expect.poll(async () => (await box(scroller)).height).toBeCloseTo(before.scroller.height, 0)

        const long = await resultSurface(surface, { source: 'Long source', markdown: false })
        const longScroller = long.root.locator(surface === 'quick' ? '.ai-card__reading' : '.result-panel')
        const start = await box(long.body)
        await long.page.mouse.dblclick(start.x + 20, start.y + 12)
        await expectSelectionBar(long.root, 'Translate selection', 'Passage')
        await long.page.screenshot({ path: info.outputPath('long.png') })
        const view = await longScroller.evaluate(node => ({ top: node.scrollTop, more: node.scrollHeight - node.clientHeight }))
        expect(view.top).toBe(0); expect(view.more).toBeGreaterThan(100)
        const longBox = await box(longScroller), longRow = await box(long.root.locator('.selection-bar:visible'))
        expect(longRow.y).toBeGreaterThanOrEqual(longBox.y + longBox.height - 1)
        const longAction = await box(long.manual)
        expect(longAction.y - longBox.y - longBox.height).toBeGreaterThanOrEqual(4)
        expect(longRow.y + longRow.height - longAction.y - longAction.height).toBeGreaterThanOrEqual(4)
        expect(longRow.y + longRow.height).toBeLessThanOrEqual((await box(long.root.locator(surface === 'quick' ? '.ai-card__tools' : '.result-toolbar'))).y + 1)
    })

    test('cancelling lookup on a long source keeps the draft and restores focus', async ({ configureProvider, resultSurface, server }) => {
        await configureProvider({ apiKey: 'sk-result-selection', language: 'en' })
        const text = 'The bank handles currency and deposits. '.repeat(18).trim()
        const { page, root } = await resultSurface(surface, { source: text })
        const field = root.locator(surface === 'quick' ? '.ai-card__lookup textarea' : '#workbench-input')
        await field.focus(); await page.keyboard.press('Control+Home')
        for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowRight')
        for (let i = 0; i < 4; i++) await page.keyboard.press('Shift+ArrowRight')
        await expectSelectionBar(root, 'Look up', 'bank')
        await page.keyboard.press('Escape')
        await expect(root.locator('.selection-bar:visible')).toHaveCount(0)
        await expect(field).toHaveValue(text); await expect(field).toBeFocused()
        for (let i = 0; i < 4; i++) await page.keyboard.press('Shift+ArrowLeft')
        await expectSelectionBar(root, 'Look up', 'bank')
        await root.getByRole('button', { name: 'Cancel selection' }).click()
        await expect(field).toHaveValue(text); await expect(field).toBeFocused()
        await expect(root.locator('.selection-bar:visible')).toHaveCount(0)
        expect(server.requests).toHaveLength(1)
    })

    test('switching from the result to the source revokes automatic translation before Copy', async ({ configureProvider, context, resultSurface, server }) => {
        await configureProvider({ apiKey: 'sk-result-selection', language: 'en' })
        await context.grantPermissions(['clipboard-read', 'clipboard-write'])
        const ui = await resultSurface(surface, { automatic: true })
        const field = ui.root.locator(surface === 'quick' ? '.ai-card__lookup textarea' : '#workbench-input')
        await selectResultParagraph(ui)
        await expect(ui.waiting).toBeVisible(); await ui.clock.runFor(499)
        await field.focus(); await expect(ui.waiting).toBeHidden()
        await ui.page.keyboard.press('Control+Home')
        for (let i = 0; i < 4; i++) await ui.page.keyboard.press('Shift+ArrowRight')
        await expectSelectionBar(ui.root, 'Look up', 'Mark')
        await ui.clock.runFor(1); expect(await ui.starts()).toHaveLength(1)
        const copy = ui.root.getByRole('button', { name: 'Copy', exact: true })
        const before = (await copy.boundingBox())!
        await ui.page.mouse.move(before.x + before.width / 2, before.y + before.height / 2)
        await ui.page.mouse.down()
        await expect(ui.root.locator('.selection-bar:visible')).toHaveCount(0)
        const during = (await copy.boundingBox())!
        expect(Math.abs(during.y - before.y)).toBeLessThan(1)
        await ui.page.mouse.up()
        await expect.poll(() => ui.page.evaluate(() => navigator.clipboard.readText())).toContain('**careful reader**')
        await expect(ui.root.locator('.selection-bar:visible')).toHaveCount(0)
        await ui.clock.runFor(501)
        expect(await ui.starts()).toHaveLength(1); expect(server.requests).toHaveLength(1)
    })

    test('default selection and native copy do not send; keyboard activation sends exactly the visible cross-style sentence', async ({ configureProvider, context, resultSurface, server }) => {
        await configureProvider({ apiKey: 'sk-result-selection', language: 'en' })
        const ui = await resultSurface(surface), original = await ui.body.textContent()
        await context.grantPermissions(['clipboard-read', 'clipboard-write'])
        const selected = await selectResultParagraph(ui)
        expect(selected).toBe(RESULT_SELECTION_SENTENCE)
        const rawCopy = await nativeResultText(ui, false)
        await ui.page.keyboard.press('Control+c'); await ui.clock.runFor(600)
        expect(await ui.page.evaluate(() => navigator.clipboard.readText())).toBe(process.platform === 'win32' ? rawCopy.replaceAll('\n', '\r\n') : rawCopy)
        expect(await ui.starts()).toHaveLength(1); expect(server.requests).toHaveLength(1)
        await tabToControl(ui.page, ui.manual); await ui.page.keyboard.press('Enter')
        await assertResultStart(ui, selected); await expect(ui.root).toHaveAttribute('data-status', 'completed')
        expect(server.requests).toHaveLength(2)
        await ui.back.click(); await expect(ui.body).toHaveText(original!); await ui.clock.runFor(600)
        await ui.forward.click(); await expect(ui.body).toContainText('选中的译文已经再次翻译。')
        expect(await ui.starts()).toHaveLength(2); expect(server.requests).toHaveLength(2)
    })

    test('stable automatic selection uses 499/500ms and one accepted task; duplicates and restoration never replay', async ({ configureProvider, resultSurface, server }) => {
        await configureProvider({ apiKey: 'sk-result-selection' })
        const ui = await resultSurface(surface, { automatic: true })
        const selected = await selectResultParagraph(ui)
        await expect(ui.waiting).toBeVisible(); await ui.clock.runFor(499)
        expect(await ui.starts()).toHaveLength(1); expect(server.requests).toHaveLength(1)
        await ui.clock.runFor(1); await assertResultStart(ui, selected)
        await expect(ui.root).toHaveAttribute('data-status', 'completed'); expect(server.requests).toHaveLength(2)
        await ui.back.click(); await ui.clock.runFor(600)
        expect(await ui.starts()).toHaveLength(2)
        await ui.forward.click(); await ui.clock.runFor(600); expect(await ui.starts()).toHaveLength(2)
    })

    test('manual activation at 499ms consumes the automatic selection once', async ({ configureProvider, resultSurface, server }) => {
        await configureProvider({ apiKey: 'sk-result-selection' }); const ui = await resultSurface(surface, { automatic: true })
        const selected = await selectResultParagraph(ui); await expect(ui.waiting).toBeVisible(); await ui.clock.runFor(499)
        await ui.manual.click(); await assertResultStart(ui, selected); await ui.clock.runFor(600)
        await expect(ui.root).toHaveAttribute('data-status', 'completed'); expect(server.requests).toHaveLength(2); expect(await ui.starts()).toHaveLength(2)
    })

    for (const action of ['copy', 'tab', 'outside', 'off'] as const) test(`${action} cancels the pending result deadline with zero late submissions`, async ({ configureProvider, context, resultSurface, server }) => {
        await configureProvider({ apiKey: 'sk-result-selection' }); const ui = await resultSurface(surface, { automatic: true })
        const selected = await selectResultParagraph(ui); await expect(ui.waiting).toBeVisible(); await ui.clock.runFor(499)
        if (action === 'copy') await ui.page.keyboard.press('Control+c')
        else if (action === 'tab') await ui.page.keyboard.press('Tab')
        else if (action === 'off') await lookupPreferences(context).uncheck()
        else if (surface === 'panel') await ui.page.locator('#workbench-input').click()
        else await ui.root.locator('.ai-card__handle').click({ position: { x: 2, y: 4 } })
        await expect(ui.waiting).toBeHidden()
        expect((await ui.clock.pending()).filter(task => task.remaining <= 500)).toHaveLength(0)
        await ui.clock.runFor(600); expect(await ui.starts()).toHaveLength(1); expect(server.requests).toHaveLength(1)
        if (action === 'copy') {
            expect(await nativeResultText(ui)).toBe(selected)
            await ui.manual.click(); await assertResultStart(ui, selected)
        }
    })

    test('a reverse native drag sends only the selected phrase and leaves hover usable after cancellation', async ({ configureProvider, resultSurface, server }) => {
        await configureProvider({ apiKey: 'sk-result-selection' }); const ui = await resultSurface(surface, { hover: true })
        const selected = await dragResultText(ui, firstResultParagraph(ui), 2, 16, true)
        expect(selected).toBe('careful reader')
        await ui.clock.runFor(300); await expect(ui.page.locator('.ai-word-popup')).toHaveCount(0)
        await ui.root.getByRole('button', { name: 'Cancel selection', exact: true }).click()
        await expect(ui.manual).toBeHidden(); expect(await ui.starts()).toHaveLength(1)
        await hoverWord(ui.page, ui.body, 'careful', ui.clock)
        await expect(ui.page.locator('.ai-word-popup')).toContainText('attentive and thoughtful')
        await dragResultText(ui, firstResultParagraph(ui), 2, 16, true)
        await expect(ui.page.locator('.ai-word-popup')).toHaveCount(0)
        await ui.manual.click(); await assertResultStart(ui, selected); await expect(ui.root).toHaveAttribute('data-status', 'completed')
        expect(server.requests).toHaveLength(3)
    })

    test('Chinese result selection resolves a fresh English direction instead of retaining the parent target', async ({ configureProvider, resultSurface, server }) => {
        await configureProvider({ apiKey: 'sk-result-selection', language: 'en' }); const ui = await resultSurface(surface, { source: 'Chinese source' })
        expect(await selectResultParagraph(ui)).toBe(RESULT_SELECTION_CHINESE)
        await ui.manual.click(); await assertResultStart(ui, RESULT_SELECTION_CHINESE)
        await expect(ui.root).toHaveAttribute('data-status', 'completed')
        const saved = (await wordData(ui.options)).history.find(item => item.text === RESULT_SELECTION_CHINESE)!
        expect(saved.targetLanguage).toBe('en'); expect(saved.result).toContain('translated back into English'); expect(server.requests).toHaveLength(2)
    })

    test('plain multi-line results use the ordinary input contract and a cached repeat starts once without another provider request', async ({ configureProvider, resultSurface, server }) => {
        await configureProvider({ apiKey: 'sk-result-selection' }); const ui = await resultSurface(surface, { source: 'Plain source', markdown: false })
        const selected = await selectResultParagraph(ui)
        expect(selected).toBe(RESULT_SELECTION_SENTENCE + '\n\nAnother plain phrase.')
        await ui.manual.click(); await assertResultStart(ui, selected); await expect(ui.root).toHaveAttribute('data-status', 'completed')
        await ui.back.click(); await selectResultParagraph(ui); await ui.manual.click()
        await assertResultStart(ui, selected, 3); await expect(ui.root).toHaveAttribute('data-status', 'completed'); expect(server.requests).toHaveLength(2)
        expect((await wordData(ui.options)).history.filter(item => item.text === selected)).toHaveLength(1)
    })

    test('dictionary body selection excludes generated titles and keeps the original dictionary result on Back', async ({ configureProvider, resultSurface, server }) => {
        await configureProvider({ apiKey: 'sk-result-selection' }); const ui = await resultSurface(surface, { source: 'serendipity' })
        const paragraph = ui.body.locator('.dictionary-examples > div > p').first(), original = await ui.body.textContent()
        const selected = await selectResultParagraph(ui, paragraph)
        expect(selected).toContain('It was pure serendipity'); expect(selected).not.toContain('Examples')
        await ui.manual.click(); await assertResultStart(ui, selected); await expect(ui.root).toHaveAttribute('data-status', 'completed')
        await ui.back.click(); await expect(ui.body).toHaveText(original!); expect(server.requests).toHaveLength(2)
    })

    test('visible oversized selection gives the ordinary limit and sends nothing', async ({ configureProvider, resultSurface, server }) => {
        await configureProvider({ apiKey: 'sk-result-selection' }); const ui = await resultSurface(surface, { source: 'Oversize source', markdown: false })
        await ui.body.locator('.plain').click({ clickCount: 3, position: { x: 3, y: 8 } })
        await expect(ui.waiting).toContainText('20,000'); await expect(ui.manual).toBeHidden(); await ui.clock.runFor(600)
        expect(await ui.starts()).toHaveLength(1); expect(server.requests).toHaveLength(1)
    })

    test('failure and ordinary Retry preserve the parent and never automatically retry a failed selection', async ({ configureProvider, resultSurface, server }) => {
        await configureProvider({ apiKey: 'sk-result-selection' }); const ui = await resultSurface(surface, { automatic: true })
        const selected = await selectResultParagraph(ui, ui.body.locator('.ai-markdown > p').filter({ hasText: /^Failure phrase$/ }))
        await ui.manual.click(); await assertResultStart(ui, selected); await expect(ui.root).toHaveAttribute('data-status', 'failed')
        await ui.clock.runFor(600); expect(await ui.starts()).toHaveLength(2)
        await ui.root.getByRole('button', { name: 'Retry', exact: true }).click()
        await expect(ui.root).toHaveAttribute('data-status', 'completed'); expect(server.requests).toHaveLength(3)
        await ui.back.click(); await expect(ui.body).toContainText(RESULT_SELECTION_SENTENCE.slice(0, 30))
    })

    test('Back cancels a held child request and restoring it does not resend', async ({ configureProvider, resultSurface, server }) => {
        await configureProvider({ apiKey: 'sk-result-selection' }); const ui = await resultSurface(surface)
        const release = server.holdNextStream()
        try {
            const selected = await selectResultParagraph(ui); await ui.manual.click(); await assertResultStart(ui, selected)
            await expect(ui.root).toHaveAttribute('data-status', 'streaming')
            await ui.back.click(); await expect.poll(() => server.requests[1]?.aborted).toBe(true)
            release(); await expect(ui.body).toContainText(RESULT_SELECTION_SENTENCE.slice(0, 30))
            await ui.forward.click(); await expect(ui.root).toHaveAttribute('data-status', 'cancelled'); await ui.clock.runFor(600)
            expect(await ui.starts()).toHaveLength(2); expect(server.requests).toHaveLength(2)
        } finally { release() }
    })
    test('Stop cancels the held child without losing its partial result or the parent', async ({ configureProvider, resultSurface, server }) => {
        await configureProvider({ apiKey: 'sk-result-selection' }); const ui = await resultSurface(surface)
        const release = server.holdNextStream()
        try {
            const selected = await selectResultParagraph(ui); await ui.manual.click(); await assertResultStart(ui, selected)
            await expect(ui.root).toHaveAttribute('data-status', 'streaming')
            await ui.root.getByRole('button', { name: 'Stop', exact: true }).click()
            await expect.poll(() => server.requests[1]?.aborted).toBe(true); release()
            await expect(ui.root).toHaveAttribute('data-status', 'cancelled'); await expect(ui.body).toContainText('选中的译文已经再次翻译。')
            await expect(ui.manual).toBeHidden(); await ui.back.click(); await expect(ui.body).toContainText(RESULT_SELECTION_SENTENCE.slice(0, 30))
            await ui.clock.runFor(600); expect(await ui.starts()).toHaveLength(2); expect(server.requests).toHaveLength(2)
        } finally { release() }
    })
    test('a single selected dictionary word takes the ordinary automatic dictionary branch', async ({ configureProvider, resultSurface, server }) => {
        await configureProvider({ apiKey: 'sk-result-selection' }); const ui = await resultSurface(surface, { source: 'serendipity' })
        if (surface === 'quick') {
            const actions = ui.root.locator('.ai-card__primary-actions button')
            await expect(actions.nth(0)).toHaveAccessibleName('Copy')
            await expect(actions.nth(1)).toHaveAccessibleName('Listen')
            await expect(actions.nth(2)).toHaveClass(/ai-card__collect/)
            await expect(actions.nth(0)).toHaveText('')
            await expect(actions.nth(1)).toHaveText('')
        }
        const span = ui.body.locator('.dictionary-definition span:not(.dictionary-pos)').first(), start = (await span.textContent())!.indexOf('unexpected')
        expect(await dragResultText(ui, span, start, start + 'unexpected'.length)).toBe('unexpected')
        await ui.manual.click(); await assertResultStart(ui, 'unexpected'); await expect(ui.root).toHaveAttribute('data-status', 'completed')
        await expect(ui.body.locator('.dictionary-term')).toHaveText('unexpected'); expect(server.requests).toHaveLength(2)
    })
    test('the new ordinary request captures the configured Japanese/English pair', async ({ configureProvider, resultSurface, server }) => {
        await configureProvider({ apiKey: 'sk-result-selection' }); const ui = await resultSurface(surface, { autoTargets: { first: 'ja', second: 'en' } })
        const selected = await selectResultParagraph(ui); await ui.manual.click()
        await expect.poll(async () => (await ui.starts()).length).toBe(2)
        expect((await ui.starts()).at(-1)).toMatchObject({ text: selected, sourceLanguage: 'auto', targetLanguage: 'auto', autoTargets: { first: 'ja', second: 'en' } })
        await expect(ui.root).toHaveAttribute('data-status', 'completed')
        expect((await wordData(ui.options)).history.find(item => item.text === selected)?.targetLanguage).toBe('ja'); expect(server.requests).toHaveLength(2)
    })
    test('Chinese controls remain reachable at a narrow viewport and large type', async ({ configureProvider, resultSurface, server }) => {
        await configureProvider({ apiKey: 'sk-result-selection', language: 'zh-CN', theme: 'dark', fontSize: 'large' })
        const ui = await resultSurface(surface, { locale: 'zh-CN' }); await resizeResult(ui, surface, { width: 320, height: 900 })
        const selected = await selectResultParagraph(ui)
        await expectSelectionBar(ui.root, '翻译选中内容', selected, '取消选择')
        await tabToControl(ui.page, ui.manual); await ui.page.keyboard.press('Space')
        await assertResultStart(ui, selected); await expect(ui.root).toHaveAttribute('data-status', 'completed')
        await ui.back.click(); await expect(ui.body).toContainText(RESULT_SELECTION_SENTENCE.slice(0, 30)); expect(server.requests).toHaveLength(2)
        expect(await ui.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    })
})

test('panel returns the exact unrun parent form alongside its old result', async ({ configureProvider, resultSurface, server }) => {
    await configureProvider({ apiKey: 'sk-result-selection' }); const ui = await resultSurface('panel'), original = await ui.body.textContent()
    await ui.page.locator('#workbench-input').fill('Unrun parent draft')
    await expect(ui.body).toHaveText(original!); const selected = await selectResultParagraph(ui)
    await ui.manual.click(); await assertResultStart(ui, selected); await expect(ui.root).toHaveAttribute('data-status', 'completed')
    await ui.back.click(); await expect(ui.page.locator('#workbench-input')).toHaveValue('Unrun parent draft'); await expect(ui.body).toHaveText(original!)
    await ui.forward.click(); await expect(ui.page.locator('#workbench-input')).toHaveValue(selected); expect(server.requests).toHaveLength(2)
})

for (const layout of ['compact', 'expanded'] as const) test(`Quick ${layout} remains available for an ordinary result branch`, async ({ configureProvider, resultSurface, server }) => {
    await configureProvider({ apiKey: 'sk-result-selection', quickCard: { layout: 'compact', startPinned: true } }); const ui = await resultSurface('quick')
    if (layout === 'expanded') await card(ui.page).getByRole('button', { name: 'Show the full card', exact: true }).click()
    const effective = layout === 'expanded' ? 'standard' : 'compact'
    const selected = await selectResultParagraph(ui); await ui.manual.click(); await assertResultStart(ui, selected)
    await expect(ui.root).toHaveAttribute('data-status', 'completed'); await expect(ui.page.locator('limid-quick-ui')).toHaveAttribute('data-layout', effective)
    await ui.back.click(); await expect(ui.page.locator('limid-quick-ui')).toHaveAttribute('data-layout', effective); expect(server.requests).toHaveLength(2)
})

test('Quick close cancels a held ordinary child without late history or replay', async ({ configureProvider, resultSurface, server }) => {
    await configureProvider({ apiKey: 'sk-result-selection' }); const ui = await resultSurface('quick'), release = server.holdNextStream()
    try {
        const selected = await selectResultParagraph(ui); await ui.manual.click(); await assertResultStart(ui, selected)
        await expect(ui.root).toHaveAttribute('data-status', 'streaming'); await ui.root.getByRole('button', { name: 'Close', exact: true }).click()
        await expect.poll(() => server.requests[1]?.aborted).toBe(true); release(); await expect(card(ui.page)).toHaveCount(0)
        await ui.clock.runFor(600); expect(await ui.starts()).toHaveLength(2)
        expect((await wordData(ui.options)).history.filter(item => item.text === selected)).toHaveLength(0)
    } finally { release() }
})

test('Quick handoff takes only the held child and stops its request', async ({ configureProvider, context, serviceWorker, extensionId, resultSurface, server }) => {
    await configureProvider({ apiKey: 'sk-result-selection' })
    await serviceWorker.evaluate(() => chrome.sidePanel.setOptions({ path: 'options.html' }))
    const panel = await context.newPage(); await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`)
    await panel.locator('#workbench-input').fill('Existing panel draft')
    const ui = await resultSurface('quick'), release = server.holdNextStream()
    try {
        const selected = await selectResultParagraph(ui); await ui.manual.click(); await assertResultStart(ui, selected)
        await expect(ui.root).toHaveAttribute('data-status', 'streaming')
        await keepPanelInTab(context)
        await ui.root.getByRole('button', { name: 'Open in side panel', exact: true }).click()
        await expect(card(ui.page)).toHaveCount(0); await expect.poll(() => server.requests[1]?.aborted).toBe(true); release()
        await expect(panel.locator('#workbench-input')).toHaveValue(selected); await expect(panel.locator('main')).toHaveAttribute('data-status', 'cancelled')
        await expect(panel.locator('.translation-result')).toContainText('选中的译文已经再次翻译。')
        await ui.clock.runFor(600); expect(await ui.starts()).toHaveLength(2); expect(server.requests).toHaveLength(2)
    } finally { release() }
})
