import { choosePageSelect } from '../fixtures/page-controls'
import type { HistoryItemV1, Settings, VocabularyItemV1, WorkbenchSession } from '@limid/contracts'
import { restoreSavedRecord } from '../fixtures/panel-records'
import type { BrowserContext, Page } from '@playwright/test'
import { card, expect, keepPanelInTab, selectElementText, test, trigger, retryTranslation, openTaskOptions } from '../fixtures/extension'
import { INLINE_SENTENCES, inlineDictionaryOutput, inlineGeneratedOutput } from '../fixtures/inline-speech-output'
import { finishPageSpeech, pageSpeech, recordContentSpeech, recordPageSpeech } from '../fixtures/inline-speech'
import { inlineSpeechForcedColors, inlineSpeechGeometry } from '../fixtures/inline-speech-geometry'

async function workspace(context: BrowserContext, extensionId: string) {
    const page = await context.newPage(); await page.goto(`chrome-extension://${extensionId}/sidepanel.html`)
    await expect(page.locator('#workbench-input')).toBeVisible(); return page
}
async function settings(context: BrowserContext, extensionId: string, markdown: boolean, layout: 'standard' | 'compact' = 'standard', fontSize: 'default' | 'large' = 'default') {
    const page = await context.newPage(); await page.goto(`chrome-extension://${extensionId}/options.html`)
    await page.evaluate(async ({ markdown, layout, fontSize }) => {
        const { settings }: { settings: Settings } = await chrome.storage.local.get('settings')
        settings.rendering.markdown = markdown; settings.translation = { autoTargets: { first: 'zh-Hans', second: 'en' }, sourceLanguage: 'fr', targetLanguage: 'ja' }; settings.quickCard.layout = layout
        settings.appearance.fontSize = fontSize
        settings.appearance.density = fontSize === 'large' ? 'compact' : 'comfortable'
        settings.revision += 1; await chrome.storage.local.set({ settings })
    }, { markdown, layout, fontSize }); await page.close()
}
async function run(page: Page, text = 'Serendipitty') {
    await page.locator('#workbench-input').fill(text); await page.locator('.run-bar button.primary').click()
    await expect(page.locator('main')).toHaveAttribute('data-status', 'completed')
}
async function session(page: Page): Promise<WorkbenchSession | undefined> {
    return page.evaluate(async () => { const window = await chrome.windows.getCurrent(), key = `workbench.window.${window.id}`; return (await chrome.storage.session.get(key))[key] as WorkbenchSession | undefined })
}
async function data(page: Page) {
    return page.evaluate(async () => {
        const history: { payload: { items: HistoryItemV1[] } } = await chrome.runtime.sendMessage({ version: 1, type: 'history.list', payload: { limit: 100 } })
        const vocabulary: { payload: { items: VocabularyItemV1[] } } = await chrome.runtime.sendMessage({ version: 1, type: 'vocabulary.list', payload: { limit: 100 } })
        return { settings: (await chrome.storage.local.get('settings')).settings as Settings, history: history.payload.items, vocabulary: vocabulary.payload.items }
    })
}

test.describe('inline reading through the real Worker and browser surfaces', () => {
    for (const markdown of [false, true]) {
        test(`Panel ${markdown ? 'Markdown' : 'text'} reads corrected Word and exact originals, with raw Copy and zero data or HTTP changes`, async ({ configureProvider, context, extensionId, server }, testInfo) => {
            await configureProvider({ apiKey: 'sk-inline', language: 'en', theme: 'light' }); await settings(context, extensionId, markdown, 'standard', markdown ? 'large' : 'default'); await recordPageSpeech(context)
            await context.grantPermissions(['clipboard-read', 'clipboard-write'])
            const page = await workspace(context, extensionId); await run(page)
            await page.setViewportSize({ width: 320, height: 780 })
            await page.locator('main').evaluate(node => { (node as HTMLElement).style.width = 'calc(100% - .5px)' })
            const raw = inlineDictionaryOutput(), buttons = page.locator('.translation-result .inline-speech')
            await expect(buttons).toHaveCount(4)
            await testInfo.attach('inline-content-boxes', { body: JSON.stringify(await inlineSpeechGeometry(buttons, 28, markdown ? 1.25 : 1)), contentType: 'application/json' })
            await expect.poll(async () => (await session(page))?.draft?.result).toBe(raw)
            await expect(page.locator('.translation-result .dictionary-term')).toHaveText('serendipity')
            await expect(page.locator('.translation-result .dictionary-examples > div')).toHaveCount(3)
            await expect(page.locator('.translation-result .dictionary-examples > div > p:first-child .inline-speech')).toHaveCount(3)
            await expect(page.locator('.translation-result .dictionary-example-translation .inline-speech')).toHaveCount(0)
            const before = await data(page), beforeSession = await session(page)
            expect(before.history).toHaveLength(1); expect(before.vocabulary).toHaveLength(0); expect(await pageSpeech(page)).toEqual([])
            await buttons.first().click()
            await inlineSpeechGeometry(buttons.first(), 28, markdown ? 1.25 : 1)
            await expect.poll(async () => (await pageSpeech(page)).length).toBe(1)
            expect((await pageSpeech(page))[0]).toMatchObject({ text: 'serendipity', lang: 'fr-FR', voice: 'controlled-fr-FR' })
            await buttons.evaluateAll(nodes => { (nodes[0] as HTMLElement).click(); (nodes[0] as HTMLElement).click(); (nodes[1] as HTMLElement).click() })
            await expect.poll(async () => (await pageSpeech(page)).length).toBe(2)
            expect((await pageSpeech(page)).map(call => call.text)).toEqual(['serendipity', INLINE_SENTENCES[0]])
            expect((await pageSpeech(page))[0]!.cancelled).toBe(true)
            await finishPageSpeech(page, 0, 'network'); await expect(buttons.nth(1)).toHaveAttribute('aria-pressed', 'true')
            await page.emulateMedia({ forcedColors: 'active' }); await buttons.nth(1).hover()
            await testInfo.attach('inline-active-hover-forced-colors', { body: JSON.stringify(await inlineSpeechForcedColors(buttons.nth(1))), contentType: 'application/json' })
            await page.mouse.move(0, 0); await inlineSpeechForcedColors(buttons.nth(1)); await buttons.nth(1).hover()
            await page.screenshot({ path: testInfo.outputPath('panel-inline-active-forced.png'), fullPage: true })
            await page.emulateMedia({ forcedColors: 'none' })
            await page.screenshot({ path: testInfo.outputPath('panel-inline-active.png'), fullPage: true })
            await buttons.nth(1).click(); await expect(buttons.nth(1)).toHaveAttribute('aria-pressed', 'false')
            await page.bringToFront(); await page.getByRole('button', { name: 'Copy', exact: true }).click()
            // The OS clipboard converts LF to CRLF on Windows; App tests also assert the exact writeText argument.
            const copied = await page.evaluate(() => navigator.clipboard.readText())
            expect(copied).toBe(process.platform === 'win32' ? raw.replaceAll('\n', '\r\n') : raw)
            expect(await data(page)).toEqual(before); expect(await session(page)).toEqual(beforeSession); expect(server.requests).toHaveLength(1)
            const messages = (server.requests[0]!.body as { messages: { content: string }[] }).messages
            expect(messages[0]!.content).toContain('Word: <word>'); expect(messages.at(-1)!.content).toBe('Look up this word: Serendipitty')
        })
        for (const layout of ['standard', 'compact'] as const) {
            test(`Quick ${layout}/${markdown ? 'Markdown' : 'text'} uses isolated-world speech, keeps parentheses and duplicates, and reports safe failure`, async ({ configureProvider, context, extensionId, openFixturePage, server }, testInfo) => {
                await configureProvider({ apiKey: 'sk-inline', language: 'en', theme: 'light' }); await settings(context, extensionId, markdown, layout, markdown ? 'large' : 'default')
                const page = await openFixturePage('word'), speech = await recordContentSpeech(context, page, extensionId)
                await selectElementText(page, '#word'); await trigger(page).click(); await expect(card(page)).toHaveAttribute('data-status', 'completed')
                const buttons = card(page).locator('.inline-speech'); await expect(buttons).toHaveCount(4)
                await card(page).locator('.ai-card__body').evaluate(node => { (node as HTMLElement).style.width = 'calc(100% - .5px)' })
                await testInfo.attach('inline-content-boxes', { body: JSON.stringify(await inlineSpeechGeometry(buttons, 24, markdown ? 1.25 : 1)), contentType: 'application/json' })
                await expect(card(page)).toHaveAttribute('data-layout', layout)
                const inspector = await workspace(context, extensionId), before = await data(inspector)
                const box = await card(page).boundingBox(), selection = await page.evaluate(() => document.getSelection()?.toString())
                expect(await speech.calls()).toEqual([]); await buttons.first().click()
                await inlineSpeechGeometry(buttons.first(), 24, markdown ? 1.25 : 1)
                await expect.poll(async () => (await speech.calls()).length).toBe(1)
                expect((await speech.calls())[0]).toMatchObject({ text: 'serendipity', lang: 'fr-FR' })
                await buttons.nth(2).focus(); await page.keyboard.press('Enter')
                await expect.poll(async () => (await speech.calls()).length).toBe(2)
                expect((await speech.calls())[1]!.text).toBe(INLINE_SENTENCES[1])
                await buttons.nth(3).click(); await expect.poll(async () => (await speech.calls()).length).toBe(3)
                expect((await speech.calls())[2]!.text).toBe(INLINE_SENTENCES[2]); expect((await speech.calls())[1]!.cancelled).toBe(true)
                await speech.finish(0, 'network'); await expect(buttons.nth(3)).toHaveAttribute('aria-pressed', 'true')
                await speech.finish(2, 'network'); await expect(card(page).getByRole('status').filter({ hasText: 'This voice needs a network connection.' })).toBeVisible()
                expect(await page.evaluate(() => document.getSelection()?.toString())).toBe(selection)
                const currentBox = (await card(page).boundingBox())!
                expect(currentBox).toMatchObject({ x: box!.x, width: box!.width })
                expect(Math.abs(currentBox.y - Math.min(box!.y, page.viewportSize()!.height - currentBox.height - 8))).toBeLessThanOrEqual(0.5)
                expect(currentBox.y).toBeGreaterThanOrEqual(8); expect(currentBox.y + currentBox.height).toBeLessThanOrEqual(page.viewportSize()!.height - 8)
                await expect(trigger(page)).toBeHidden()
                await page.screenshot({ path: testInfo.outputPath('quick-inline-safe-failure.png'), fullPage: true })
                expect(await data(inspector)).toEqual(before); expect(server.requests).toHaveLength(1)
                await card(page).locator('.ai-card__header').getByRole('button', { name: 'Close', exact: true }).click(); await expect(card(page)).toHaveCount(0); await speech.dispose()
            })
        }
    }

    test('contextual lookup preserves the exact JSON range and reads the retained source language', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-inline', language: 'en' }); await recordPageSpeech(context)
        const page = await workspace(context, extensionId), raw = 'The bank lends money beside the river bank.'
        await page.locator('#workbench-input').fill(raw); await choosePageSelect(page.getByRole('combobox', { name: 'From', exact: true }), 'en')
        await page.locator('#workbench-input').focus(); await page.keyboard.press('Control+Home')
        for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowRight')
        for (let i = 0; i < 4; i++) await page.keyboard.press('Shift+ArrowRight')
        await page.locator('.lookup-submit').click(); await expect(page.locator('main')).toHaveAttribute('data-status', 'completed')
        await expect(page.locator('.inline-speech')).toHaveCount(4); await page.locator('.inline-speech').first().click()
        await expect.poll(async () => (await pageSpeech(page)).length).toBe(1); expect((await pageSpeech(page))[0]).toMatchObject({ text: 'bank', lang: 'en-US' })
        const messages = (server.requests[0]!.body as { messages: { role: string; content: string }[] }).messages
        expect(JSON.parse(messages.at(-1)!.content)).toEqual({ contextBefore: 'The ', selectedWord: 'bank', contextAfter: raw.slice(8), selectionStart: 4, selectionEnd: 8 })
        expect(messages[0]!.content).toContain('Meaning in context:'); expect(server.requests).toHaveLength(1)
    })

    test('Make Sentences exposes ten target-language originals without a word button or vocabulary writes', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-inline', language: 'en' }); await recordPageSpeech(context)
        const page = await workspace(context, extensionId), terms = Array.from({ length: 10 }, (_, i) => `term ${i + 1}`)
        await openTaskOptions(page); await choosePageSelect(page.getByRole('combobox', { name: 'Action', exact: true }), 'make-sentences')
        await choosePageSelect(page.getByRole('combobox', { name: 'To', exact: true }), 'fr'); await run(page, terms.join('\n'))
        await expect(page.locator('.inline-speech')).toHaveCount(10)
        await page.locator('.inline-speech').last().click(); await expect.poll(async () => (await pageSpeech(page)).length).toBe(1)
        expect((await pageSpeech(page))[0]).toMatchObject({ text: 'Nous découvrons term 10 ensemble (chaque matin).', lang: 'fr-FR' })
        const messages = (server.requests[0]!.body as { messages: { content: string }[] }).messages
        expect(JSON.parse(messages.at(-1)!.content)).toEqual({ terms }); expect(messages[0]!.content).toContain('Examples:')
        const current = await data(page); expect(current.vocabulary).toEqual([]); expect(current.history[0]!.result).toBe(inlineGeneratedOutput(terms)); expect(server.requests).toHaveLength(1)
    })

    for (const key of ['sk-inline-limit', 'sk-inline-invalid', 'sk-word']) {
        test(`keeps ${key} as ordinary safe content with no partial inline controls`, async ({ configureProvider, context, extensionId, server }) => {
            await configureProvider({ apiKey: key, language: 'en' }); await recordPageSpeech(context)
            const page = await workspace(context, extensionId); await run(page)
            await expect(page.locator('.translation-result')).not.toBeEmpty(); await expect(page.locator('.inline-speech')).toHaveCount(0)
            await expect(page.locator('.translation-result script, .translation-result img')).toHaveCount(0)
            expect(await pageSpeech(page)).toEqual([]); expect(server.requests).toHaveLength(1)
            if (key === 'sk-inline-limit') expect((await data(page)).history[0]!.resultTruncated).toBe(true)
            await page.getByRole('button', { name: 'Listen', exact: true }).click()
            await expect.poll(async () => (await pageSpeech(page)).length).toBe(1)
            if (key !== 'sk-word') expect((await pageSpeech(page))[0]!.text).toContain('Word: serendipity')
            await page.getByRole('button', { name: 'Stop reading', exact: true }).click()
            expect((await pageSpeech(page))[0]!.cancelled).toBe(true); expect(server.requests).toHaveLength(1)
        })
    }

    test('Stop/Retry, History and a reopened window rebuild anchors with zero automatic TTS or extra HTTP', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-inline', language: 'en' }); await recordPageSpeech(context)
        let page = await workspace(context, extensionId)
        server.holdNextStream()
        await page.locator('#workbench-input').fill('Serendipitty'); await page.locator('.run-bar button.primary').click()
        await expect(page.locator('main')).toHaveAttribute('data-status', 'streaming'); await expect(page.locator('.inline-speech')).toHaveCount(0)
        await page.getByRole('button', { name: 'Stop', exact: true }).click(); await expect(page.locator('main')).toHaveAttribute('data-status', 'cancelled')
        await retryTranslation(page); await expect(page.locator('main')).toHaveAttribute('data-status', 'completed')
        await expect(page.locator('.inline-speech')).toHaveCount(4); await page.locator('.inline-speech').first().click()
        await expect.poll(async () => (await pageSpeech(page)).length).toBe(1)
        await page.getByRole('button', { name: 'History', exact: true }).click(); expect((await pageSpeech(page))[0]!.cancelled).toBe(true)
        await restoreSavedRecord(page.locator('.history-item').first())
        await expect(page.locator('.record-restore')).toHaveCount(0)
        await expect(page.locator('.inline-speech')).toHaveCount(4); expect(await pageSpeech(page)).toHaveLength(1)
        await expect.poll(async () => (await session(page))?.draft?.result).toBe(inlineDictionaryOutput())
        await page.close(); page = await workspace(context, extensionId)
        await expect(page.locator('.inline-speech')).toHaveCount(4); expect(await pageSpeech(page)).toEqual([]); expect(server.requests).toHaveLength(2)
    })

    test('Quick handoff stops its operation and restores raw anchors/input in Panel without a request or automatic reading', async ({ configureProvider, context, extensionId, openFixturePage, server }) => {
        await configureProvider({ apiKey: 'sk-inline', language: 'en' }); await settings(context, extensionId, true); await recordPageSpeech(context)
        const page = await openFixturePage('word'), speech = await recordContentSpeech(context, page, extensionId)
        await selectElementText(page, '#word'); await trigger(page).click(); await expect(card(page)).toHaveAttribute('data-status', 'completed')
        await card(page).locator('.inline-speech').first().click(); await expect.poll(async () => (await speech.calls()).length).toBe(1)
        await keepPanelInTab(context)
        await card(page).getByRole('button', { name: 'Open in side panel', exact: true }).click(); await expect(card(page)).toHaveCount(0)
        expect((await speech.calls())[0]!.cancelled).toBe(true)
        const panel = await workspace(context, extensionId); await expect(panel.locator('.inline-speech')).toHaveCount(4)
        await expect.poll(async () => (await session(panel))?.draft?.result).toBe(inlineDictionaryOutput())
        expect((await session(panel))?.draft).toMatchObject({ sourceLanguage: 'fr', targetLanguage: 'ja', text: 'Serendipity', result: inlineDictionaryOutput() })
        expect(await pageSpeech(panel)).toEqual([]); expect(server.requests).toHaveLength(1); await speech.dispose()
    })
})
