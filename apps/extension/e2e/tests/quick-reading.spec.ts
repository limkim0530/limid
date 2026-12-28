import type { Locator, Page } from '@playwright/test'
import { splitSpeechText } from '@limid/core/speech'
import { card, expect, resizeViewport, test, trigger, waitForKernelReady } from '../fixtures/extension'
import { CHANGELOG_SOURCE, CHANGELOG_TEXT } from '../fixtures/changelog-output'
import { recordContentSpeech, recordPageSpeech, pageSpeech, finishPageSpeech } from '../fixtures/inline-speech'
import { expectReadingToolsGap } from '../fixtures/quick-original'
import { quickCopyFeedback } from '../fixtures/quick-copy-feedback'
import { timerClock } from '../fixtures/timer-clock'
import { nativePublicRows } from '../fixtures/backup-snapshot'
import { dragResultText, resultSurface, type ResultSurface } from '../fixtures/result-selection'

async function openParagraph(page: Page) {
    const points = await page.locator('#para').evaluate(node => {
        const text = node.firstChild!, a = document.createRange(), b = document.createRange()
        a.setStart(text, 0); a.setEnd(text, 1); b.setStart(text, text.textContent!.length - 2); b.setEnd(text, text.textContent!.length)
        const start = a.getBoundingClientRect(), end = b.getBoundingClientRect()
        return { start: { x: start.left + .1, y: start.top + start.height / 2 }, end: { x: end.right - .1, y: end.top + end.height / 2 } }
    })
    await page.mouse.move(points.start.x, points.start.y); await page.mouse.down(); await page.mouse.move(points.end.x, points.end.y, { steps: 12 }); await page.mouse.up()
    await expect.poll(() => page.evaluate(() => document.getSelection()?.toString().trim())).toBe((await page.locator('#para').textContent())!.trim())
    await trigger(page).click()
}

async function readingGeometry(root: Locator, size: number, original: boolean) {
    const values = await root.evaluate(node => {
        const box = (selector: string) => node.querySelector(selector)!.getBoundingClientRect()
        const source = node.querySelector('textarea'), controls = node.querySelector('.ai-card__controls')?.getBoundingClientRect(), reading = box('.ai-card__reading')
        const tools = box('.ai-card__primary-actions > button'), sourceTools = node.querySelector('.ai-card__original-tools > button')?.getBoundingClientRect()
        const icons = Array.from(node.querySelectorAll('.ai-card__original-tools > .ai-btn--icon, .ai-card__primary-actions > .ai-btn--icon')).map(button => {
            const rect = button.getBoundingClientRect(), next = button.nextElementSibling?.getBoundingClientRect()
            return { width: rect.width, height: rect.height, gap: button.nextElementSibling?.matches('.ai-btn--icon') ? next!.left - rect.right : undefined }
        })
        return { icons, short: (node.getRootNode() as ShadowRoot).host.hasAttribute('data-short'), resultGap: tools.top - reading.bottom,
            sourceGap: source && sourceTools ? sourceTools.top - source.getBoundingClientRect().bottom : null,
            rightDifference: source && controls ? source.getBoundingClientRect().right - (controls.right - 1) : null,
            insetLeft: controls ? controls.left - reading.left : null,
            insetRight: controls ? reading.right - controls.right : null,
            sourceStartDifference: sourceTools && controls ? sourceTools.left - (controls.left + 7) : null,
            resultStartDifference: tools.left - (reading.left + 10) }
    })
    for (const icon of values.icons) {
        expect(icon.width).toBe(size); expect(icon.height).toBe(size)
        // Icon rows use a 2 px gap.
        if (icon.gap !== undefined) expect(Math.abs(icon.gap - 2)).toBeLessThanOrEqual(.05)
    }
    expectReadingToolsGap(values.resultGap, values.short)
    expect(Math.abs(values.resultStartDifference)).toBeLessThanOrEqual(.05)
    if (original) {
        expectReadingToolsGap(values.sourceGap!, values.short)
        expect(Math.abs(values.rightDifference!)).toBeLessThanOrEqual(.05)
        expect(Math.abs(values.insetLeft! - 12)).toBeLessThanOrEqual(.05)
        expect(Math.abs(values.insetRight! - 12)).toBeLessThanOrEqual(.05)
        expect(Math.abs(values.sourceStartDifference!)).toBeLessThanOrEqual(.05)
    } else await expect(root.locator('textarea,.ai-card__original-tools')).toHaveCount(0)
    return values
}

for (const layout of ['standard', 'compact'] as const) for (const language of ['en', 'zh-CN'] as const) {
    test(`reading geometry ${layout} ${language} stays aligned at natural, manual and fractional short sizes`, async ({ configureProvider, openFixturePage, context, extensionId, server }, info) => {
        const large = language === 'zh-CN'
        await configureProvider({ apiKey: 'sk-changelog', language, theme: large ? 'dark' : 'light', fontSize: large ? 'large' : 'default', quickCard: { layout, startPinned: true } })
        const page = await openFixturePage(), speech = await recordContentSpeech(context, page, extensionId)
        await resizeViewport(page, { width: 1024, height: 900 })
        await page.locator('#para').evaluate(node => { node.textContent = 'A long original passage about GitHub and the REST API. '.repeat(22) })
        await openParagraph(page)
        const root = card(page), reading = root.locator('.ai-card__reading'), size = large ? 35 : 28
        await expect(root).toHaveAttribute('data-status', 'completed'); await expect(root.locator('.ai-markdown')).toBeVisible()
        if (layout === 'standard') await expect(root.locator('textarea')).toHaveAttribute('readonly', '')
        await readingGeometry(root, size, layout === 'standard')
        const handle = root.locator('.ai-card__size'); await expect(handle).toBeEnabled()
        await handle.press('ArrowDown'); await readingGeometry(root, size, layout === 'standard')
        if (layout === 'standard') {
            const source = root.locator('textarea'), before = await reading.evaluate(node => node.scrollTop)
            await source.hover(); await page.mouse.wheel(0, 5000)
            await expect.poll(() => source.evaluate(node => node.scrollTop)).toBeGreaterThan(0)
            expect(await reading.evaluate(node => node.scrollTop)).toBe(before)
            await readingGeometry(root, size, true)
        }
        await resizeViewport(page, { width: 320, height: 240 })
        await page.evaluate(() => { document.documentElement.style.width = '319.625px' })
        await handle.press('Shift+ArrowDown'); await readingGeometry(root, size, layout === 'standard')
        for (const button of await root.locator('.ai-card__original-tools button,.ai-card__primary-actions > .ai-btn--icon,.ai-card__size').all()) {
            await button.scrollIntoViewIfNeeded(); await button.click({ trial: true })
        }
        const bounds = await root.evaluate(node => { const box = node.getBoundingClientRect(); return { left: box.left, right: box.right, top: box.top, bottom: box.bottom, width: document.documentElement.clientWidth } })
        expect(bounds.left).toBeGreaterThanOrEqual(7.98); expect(bounds.right).toBeLessThanOrEqual(bounds.width - 7.98)
        expect(bounds.top).toBeGreaterThanOrEqual(7.98); expect(bounds.bottom).toBeLessThanOrEqual(232.02)
        expect(await handle.boundingBox()).toMatchObject({ width: 14, height: 14 })
        await info.attach('reading-geometry', { body: JSON.stringify(await readingGeometry(root, size, layout === 'standard')), contentType: 'application/json' })
        await page.screenshot({ path: info.outputPath('reading-short.png') }); expect(server.requests).toHaveLength(1)
        await speech.dispose()
    })
}

for (const fontSize of ['default', 'large'] as const) test(`original and result gaps stay equal beside the ${fontSize} write icon button`, async ({ configureProvider, openFixturePage, context, extensionId }) => {
    await configureProvider({ apiKey: 'sk-changelog', language: 'en', fontSize })
    const page = await openFixturePage(), speech = await recordContentSpeech(context, page, extensionId)
    const field = page.locator('#ta'); await field.fill(CHANGELOG_SOURCE)
    await field.press('Control+Home'); await field.press('Control+Shift+End'); await trigger(page).click()
    await expect(card(page)).toHaveAttribute('data-status', 'completed')
    await expect(card(page).locator('.ai-card__write')).toBeEnabled()
    await readingGeometry(card(page), fontSize === 'large' ? 35 : 28, true)
    await speech.dispose()
})

for (const language of ['en', 'zh-CN'] as const) test(`five titles stay fixed through copy, speech and vocabulary states in ${language}`, async ({ configureProvider, openFixturePage, context, extensionId, serviceWorker, server }) => {
    await configureProvider({ apiKey: 'sk-ok', language, quickCard: { startPinned: true } })
    const page = await openFixturePage(), speech = await recordContentSpeech(context, page, extensionId)
    const copy = await quickCopyFeedback(page, extensionId), clock = await timerClock(page, extensionId, { delays: [1500] })
    await page.locator('#para').evaluate(node => { node.textContent = 'Hello world' })
    await openParagraph(page); const root = card(page)
    await expect(root).toHaveAttribute('data-status', 'completed')
    const zh = language === 'zh-CN', original = root.getByTitle(zh ? '复制原文' : 'Copy original', { exact: true }), translated = root.getByTitle(zh ? '复制译文' : 'Copy translation', { exact: true })
    await original.click(); await expect(original).toHaveAccessibleName(zh ? '已复制原文' : 'Original copied')
    await translated.click(); await expect(translated).toHaveAccessibleName(zh ? '已复制' : 'Copied')
    const copies = (await copy.state()).copies; expect(copies.map(value => value.text)).toEqual(['Hello world', '敏捷的棕色狐狸跳过了懒狗。'])
    expect(copies.every(value => value.native === 'success')).toBe(true)
    for (const [index, title] of (zh ? ['朗读原文', '朗读译文'] : ['Read original', 'Read translation']).entries()) {
        const button = root.getByTitle(title, { exact: true }); await button.click()
        await expect(button).toHaveAttribute('aria-pressed', 'true'); await expect(button).toHaveAccessibleName(zh ? '停止朗读' : 'Stop reading')
        expect((await speech.calls())[index]?.text).toBe(index ? copies[1]!.text : copies[0]!.text)
        await button.click(); await expect(button).toHaveAttribute('aria-pressed', 'false')
    }
    const save = root.getByTitle(zh ? '收藏到生词本' : 'Save to vocabulary', { exact: true })
    await expect(save).toBeEnabled(); await save.click(); await expect(save).toHaveAttribute('aria-pressed', 'true')
    expect((await nativePublicRows(serviceWorker)).vocabulary).toHaveLength(1)
    await save.click()
    // The busy state also clears aria-pressed while the Worker is still removing the word.
    await expect(save).toHaveAccessibleName(zh ? '收藏' : 'Save word')
    await expect(save).toBeEnabled()
    await expect(save).toHaveAttribute('aria-pressed', 'false')
    expect((await nativePublicRows(serviceWorker)).vocabulary).toHaveLength(0); expect(server.requests).toHaveLength(1)
    await clock.dispose(); await copy.restore(); await speech.dispose()
})

for (const surface of ['quick', 'panel'] as const) test(`${surface} renders changelog breaks while preserving raw copy, history and selected text`, async ({ configureProvider, context, extensionId, server, serviceWorker }) => {
    await configureProvider({ apiKey: 'sk-changelog', language: 'en', quickCard: { startPinned: true } })
    await recordPageSpeech(context)
    let ui: ResultSurface
    if (surface === 'panel') ui = await resultSurface(surface, context, extensionId, server, async () => [], { source: CHANGELOG_SOURCE })
    else {
        const page = await context.newPage(); await page.setViewportSize({ width: 1024, height: 900 }); await page.goto(server.pageUrl('quick-contextual')); await waitForKernelReady(page, extensionId); await page.bringToFront()
        const field = page.locator('#field'); await field.fill(CHANGELOG_SOURCE); await field.press('Control+Home'); await field.press('Control+Shift+End')
        await trigger(page).click(); const root = card(page); await expect(root).toHaveAttribute('data-status', 'completed')
        await expect(root.locator('.result-selection')).toHaveCount(1)
        ui = { page, root, surface, locale: 'en', body: root.locator('.ai-card__result'), starts: async () => [], options: page,
            manual: root.getByRole('button', { name: 'Translate selection', exact: true }), waiting: root.locator('.result-selection [role="status"]'),
            back: root.getByRole('button', { name: 'Back', exact: true }), forward: root.getByRole('button', { name: 'Forward', exact: true }),
            clock: await timerClock(page, extensionId, { delays: [500, 300] }) }
    }
    if (surface === 'quick') {
        await resizeViewport(ui.page, { width: 320, height: 820 })
        await expect.poll(() => ui.root.evaluate(element => element.getBoundingClientRect().width)).toBeLessThanOrEqual(304)
    }
    const markdown = ui.body.locator('.ai-markdown'), paragraph = markdown.locator(':scope > p').first()
    await expect(markdown.locator(':scope > p')).toHaveCount(2); await expect(paragraph.locator('br')).toHaveCount(4)
    const paragraphs = await markdown.locator(':scope > p').evaluateAll(nodes => nodes.map(node => ({ top: node.getBoundingClientRect().top, bottom: node.getBoundingClientRect().bottom })))
    expect(paragraphs[1]!.top - paragraphs[0]!.bottom).toBe(10)
    const lines = await paragraph.evaluate(node => {
        const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT), lines: { text: string; first: number; last: number }[] = []
        for (let text = walker.nextNode(); text; text = walker.nextNode()) {
            const range = document.createRange(); range.selectNodeContents(text)
            const boxes = Array.from(range.getClientRects()); lines.push({ text: text.textContent!, first: boxes[0]!.top, last: boxes.at(-1)!.top })
        }
        return lines
    })
    expect(lines.map(line => line.text)).toEqual(CHANGELOG_TEXT.split(/\r\n|\n/).slice(0, 5))
    for (let index = 1; index < lines.length; index++) expect(lines[index]!.first).toBeGreaterThan(lines[index - 1]!.last)
    if (surface === 'quick') expect(lines[1]!.last).toBeGreaterThan(lines[1]!.first)
    const request = server.requests[0]!.body as { messages: { role: string; content: string }[] }
    expect(request.messages[0]!.content).toContain('Preserve explicit line breaks')
    expect(request.messages.at(-1)!.content.endsWith(CHANGELOG_SOURCE)).toBe(true)
    await expect.poll(async () => (await nativePublicRows(serviceWorker)).history[0]?.result).toBe(CHANGELOG_TEXT)
    if (surface === 'quick') {
        const copy = await quickCopyFeedback(ui.page, extensionId)
        await ui.root.getByTitle('Copy translation', { exact: true }).click()
        await expect.poll(async () => (await copy.state()).copies[0]?.native).toBe('success')
        expect((await copy.state()).copies[0]?.text).toBe(CHANGELOG_TEXT); await copy.restore()
    } else {
        await context.grantPermissions(['clipboard-read', 'clipboard-write'])
        await ui.page.evaluate(() => {
            const original = navigator.clipboard.writeText.bind(navigator.clipboard), copies: string[] = []
            Object.assign(window, { __limidE2ECopies: copies })
            navigator.clipboard.writeText = (text: string) => { copies.push(text); return original(text) }
        })
        await ui.root.getByRole('button', { name: 'Copy', exact: true }).click()
        expect(await ui.page.evaluate(() => (window as unknown as { __limidE2ECopies: string[] }).__limidE2ECopies)).toEqual([CHANGELOG_TEXT])
        // Windows normalizes clipboard line endings. The native write argument above stays byte-for-byte intact.
        expect((await ui.page.evaluate(() => navigator.clipboard.readText())).replaceAll('\r\n', '\n')).toBe(CHANGELOG_TEXT.replaceAll('\r\n', '\n'))
        await ui.root.getByRole('button', { name: 'Listen', exact: true }).click()
        const chunks = splitSpeechText(CHANGELOG_TEXT)
        for (const [index, text] of chunks.entries()) {
            await expect.poll(async () => (await pageSpeech(ui.page))[index]?.text).toBe(text)
            await finishPageSpeech(ui.page, index)
        }
        expect((await pageSpeech(ui.page)).map(call => call.text)).toEqual(chunks)
        await expect(ui.root.getByRole('button', { name: 'Listen', exact: true })).toHaveAttribute('aria-pressed', 'false')
    }
    expect(await dragResultText(ui, paragraph, 0, lines[0]!.text.length + lines[1]!.text.length)).toBe(lines.slice(0, 2).map(line => line.text).join('\n'))
    expect(server.requests).toHaveLength(1); await ui.clock.dispose()
})
