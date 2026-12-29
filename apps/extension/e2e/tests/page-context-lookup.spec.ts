import { test } from '../fixtures/frame-test'
import { lookupPreferences } from '../fixtures/automatic-contextual-lookup'
import { expect, resizeViewport, retryTranslation } from '../fixtures/extension'
import { waitForFrameKernelReady } from '../fixtures/frame-context'
import { frameText } from '../fixtures/frame-page'
import { pageContextCard, pageContextPayload, pageContextSend, pageContextCancel, pageContextStatus, pageContextText, pageContextView, openPageContextGroup, ordinaryControlSettings, changePageContextSettings, selectPageContextControl, selectReadonlyPageContextControl, selectPageContextWord, sendPageContext } from '../fixtures/page-context-lookup'
import { CONTROL_CONTEXT_TEXT, PAGE_CONTEXT_TEXT } from '../fixtures/page-context-page'
import { sideButton } from '../fixtures/navigation'
import { withBlankFrameSelectionDiagnostics } from '../fixtures/frame-selection-diagnostics'
import { expectQuickOriginal } from '../fixtures/quick-original'

test.describe('explicit complete webpage context', () => {
    for (const variant of [
        { locale: 'en', theme: 'light', width: 800, layout: 'standard' },
        { locale: 'zh-CN', theme: 'dark', width: 320, layout: 'compact' },
    ] as const) test(`two trusted actions, complete second occurrence and cached parent in ${variant.locale}/${variant.theme}`, async ({ configureProvider, context, openFixturePage, server }, testInfo) => {
        await configureProvider({ apiKey: 'sk-context', theme: variant.theme, language: variant.locale, quickCard: { layout: variant.layout } })
        await lookupPreferences(context).check()
        const page = await openFixturePage('page-context'); await resizeViewport(page, { width: variant.width, height: 1000 })
        await selectPageContextWord(page, '#second-word')
        const card = pageContextCard(page), parent = await card.locator('.ai-card__result').textContent()
        expect(server.requests).toHaveLength(1)
        await openPageContextGroup(page)
        await pageContextView(page).evaluate(element => (element as HTMLButtonElement).click())
        await expect(pageContextText(page)).toBeHidden(); expect(server.requests).toHaveLength(1)
        await pageContextView(page).focus(); await page.keyboard.press('Enter')
        await expect(pageContextText(page)).toHaveText(PAGE_CONTEXT_TEXT, { useInnerText: false })
        const preview = await pageContextText(page).textContent(); expect(preview).toBe(PAGE_CONTEXT_TEXT)
        expect(await pageContextText(page).locator('mark').textContent()).toBe('bank')
        expect(await pageContextText(page).evaluate(element => [...element.childNodes].map(node => node.textContent).join(''))).toBe(preview)
        expect(server.requests).toHaveLength(1)
        await pageContextCancel(page).click()
        await expect(card.locator('.ai-card__picker')).toBeFocused()
        await expect(card.locator('.ai-card__result')).toHaveText(parent ?? '')
        await openPageContextGroup(page); await pageContextView(page).click(); await sendPageContext(page)
        const payload = pageContextPayload(server), start = PAGE_CONTEXT_TEXT.lastIndexOf('bank')
        expect(payload).toEqual({ contextBefore: PAGE_CONTEXT_TEXT.slice(0, start), selectedWord: 'bank', contextAfter: PAGE_CONTEXT_TEXT.slice(start + 4), selectionStart: start, selectionEnd: start + 4 })
        expect(JSON.stringify(server.requests.at(-1)?.body)).not.toMatch(/HIDDEN_MARKER|IGNORE_MARKER|OTHER_FIELD_MARKER|SCRIPT_MARKER|HREF_MARKER|SIBLING_MARKER/)
        expect(server.requests).toHaveLength(2)
        const completed = await card.locator('.ai-card__result').textContent()
        await sideButton(page, card.locator('.ai-card__result'), 3)
        await expect(card.locator('.ai-card__result')).toHaveText(parent ?? '')
        await expectQuickOriginal(card, 'bank')
        await openPageContextGroup(page); await pageContextView(page).click()
        await expect(pageContextText(page)).toHaveText(PAGE_CONTEXT_TEXT, { useInnerText: false })
        await pageContextCancel(page).click(); await expect(card.locator('.ai-card__picker')).toBeFocused()
        await sideButton(page, card.locator('.ai-card__result'), 4)
        await expect(card.locator('.ai-card__result')).toHaveText(completed ?? '')
        await expectQuickOriginal(card, PAGE_CONTEXT_TEXT)
        expect(server.requests).toHaveLength(2)
        await page.screenshot({ path: testInfo.outputPath('page-context-completed.png') })
    })

    for (const protocol of ['openai-chat', 'openai-responses', 'anthropic-messages', 'gemini-generate-content'] as const) test(`approved page JSON uses the existing ${protocol} gateway`, async ({ configureProvider, openFixturePage, server }) => {
        await configureProvider({ apiKey: 'sk-context', protocol })
        const page = await openFixturePage('page-context'); await selectPageContextWord(page, '#first-word')
        await openPageContextGroup(page); await pageContextView(page).click(); await sendPageContext(page)
        const start = PAGE_CONTEXT_TEXT.indexOf('bank')
        expect(pageContextPayload(server)).toEqual({ contextBefore: PAGE_CONTEXT_TEXT.slice(0, start), selectedWord: 'bank', contextAfter: PAGE_CONTEXT_TEXT.slice(start + 4), selectionStart: start, selectionEnd: start + 4 })
        expect(server.requests).toHaveLength(2); expect(server.requests.at(-1)?.protocol).toBe(protocol)
    })

    for (const selector of ['#field', '#readonly-field', '#shadow-field', '#input-field']) test(`only the original ${selector} value is previewed after a native selection`, async ({ configureProvider, openFixturePage, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-context' })
        await ordinaryControlSettings(context, extensionId)
        const page = await openFixturePage('page-context'), text = selector === '#input-field' ? 'Before bank text after' : CONTROL_CONTEXT_TEXT
        const start = selector === '#readonly-field' ? text.indexOf('bank') : text.lastIndexOf('bank')
        if (selector === '#readonly-field') await selectReadonlyPageContextControl(page, selector)
        else await selectPageContextControl(page, selector, start, start + 4)
        const card = pageContextCard(page), parent = await card.locator('.ai-card__result').textContent()
        if (selector !== '#readonly-field') await expect(card.getByRole('button', { name: 'Write at cursor', exact: true })).toBeEnabled()
        await openPageContextGroup(page); await pageContextView(page).click()
        expect(await pageContextText(page).textContent()).toBe(text)
        await sendPageContext(page); expect(pageContextPayload(server).selectionStart).toBe(start)
        await expect(card.getByRole('button', { name: 'Write at cursor', exact: true })).toHaveCount(0)
        await card.getByRole('button', { name: 'Back', exact: true }).click()
        await expect(card.locator('.ai-card__result')).toHaveText(parent ?? '')
        await expectQuickOriginal(card, text.slice(start, start + 4))
        // The card keeps its caret writer through the lookup; a read-only field never offered a caret.
        if (selector === '#readonly-field') await expect(card.getByRole('button', { name: 'Write at cursor', exact: true })).toHaveCount(0)
        else await expect(card.getByRole('button', { name: 'Write at cursor', exact: true })).toBeEnabled()
        expect(server.requests).toHaveLength(2)
    })

    for (const change of ['prefix', 'changed-back', 'same-word-new-node', 'remove-reattach', 'ancestor-hidden']) test(`a prepared DOM ${change} never submits the old context`, async ({ configureProvider, openFixturePage, server }) => {
        await configureProvider({ apiKey: 'sk-context' })
        const page = await openFixturePage('page-context'); await selectPageContextWord(page, '#second-word')
        await openPageContextGroup(page); await pageContextView(page).click()
        await page.evaluate(change => {
            const p = document.querySelector('#passage')!, word = document.querySelector('#second-word')!
            if (change === 'prefix') (p.firstChild as Text).appendData(' changed')
            if (change === 'changed-back') { const text = p.firstChild as Text, value = text.data; text.data = value + ' changed'; text.data = value }
            if (change === 'same-word-new-node') word.replaceChildren(document.createTextNode('bank'))
            if (change === 'remove-reattach') { const parent = p.parentNode!, next = p.nextSibling; p.remove(); parent.insertBefore(p, next) }
            if (change === 'ancestor-hidden') { const wrapper = document.createElement('section'); p.replaceWith(wrapper); wrapper.append(p); wrapper.style.display = 'none' }
        }, change)
        if (await pageContextSend(page).isEnabled()) await pageContextSend(page).click()
        await expect(pageContextSend(page)).toBeDisabled()
        await expect(pageContextStatus(page)).toContainText(/changed|unavailable/)
        expect(server.requests).toHaveLength(1)
    })

    test('a programmatic control value change without an event consumes the preview and keeps the parent', async ({ configureProvider, openFixturePage, server }) => {
        await configureProvider({ apiKey: 'sk-context' })
        const page = await openFixturePage('page-context'); await selectPageContextControl(page, '#field', 7, 11)
        await openPageContextGroup(page); await pageContextView(page).click()
        await page.locator('#field').evaluate(element => { (element as HTMLTextAreaElement).value += ' changed without an event' })
        await pageContextSend(page).click(); await expect(pageContextSend(page)).toBeDisabled()
        await expect(pageContextStatus(page)).toContainText('changed'); expect(server.requests).toHaveLength(1)
    })

    for (const selector of ['#alone-word', '#no-block-word', '#large-word', '#huge-word', '#nested-word', '#editable-word']) test(`${selector} safely refuses complete context without trimming or a fallback request`, async ({ configureProvider, openFixturePage, server }) => {
        await configureProvider({ apiKey: 'sk-context' })
        const page = await openFixturePage('page-context'); await selectPageContextWord(page, selector)
        await openPageContextGroup(page); await pageContextView(page).click()
        await expect(pageContextSend(page)).toBeHidden()
        await expect(pageContextStatus(page)).toContainText(/unavailable|reading limit/)
        expect(server.requests).toHaveLength(1)
        await expect(pageContextCard(page)).toHaveAttribute('data-status', 'completed')
    })

    test('a trusted double click sends once; Retry uses approved text after the page changes and Escape cancels a new preview', async ({ configureProvider, openFixturePage, server }) => {
        await configureProvider({ apiKey: 'sk-context' })
        const page = await openFixturePage('page-context'); await selectPageContextWord(page, '#second-word')
        await openPageContextGroup(page); await pageContextView(page).click()
        await page.keyboard.press('Escape')
        await expect(pageContextCard(page).locator('.ai-card__picker')).toBeFocused()
        await openPageContextGroup(page); await expect(pageContextText(page)).toBeHidden()
        await pageContextView(page).click()
        const body = await pageContextCard(page).locator('.ai-card__body').elementHandle()
        await pageContextSend(page).dblclick(); await expect.poll(() => body.evaluate(element => element.isConnected)).toBe(false); await body.dispose()
        await expect(pageContextCard(page)).toHaveAttribute('data-status', 'completed'); expect(server.requests).toHaveLength(2)
        await page.locator('#passage').evaluate(element => element.textContent = 'The page is entirely different now.')
        await retryTranslation(pageContextCard(page))
        await expect.poll(() => server.requests.length).toBe(3)
        await expect(pageContextCard(page)).toHaveAttribute('data-status', 'completed')
        const payload = pageContextPayload(server); expect(payload.contextBefore + payload.selectedWord + payload.contextAfter).toBe(PAGE_CONTEXT_TEXT)
    })

    for (const name of ['same', 'cross', 'blank', 'srcdoc', 'trusted'] as const) test(`native ${name} frame context stays in its original document`, async ({ configureProvider, framePage, extensionId, server }, testInfo) => {
        await configureProvider({ apiKey: 'sk-context' })
        const page = await framePage.open(), frame = framePage.frame(page, name)
        await waitForFrameKernelReady(page, frame, extensionId)
        await withBlankFrameSelectionDiagnostics({ enabled: name === 'blank', page, frame, extensionId, testInfo, origin: 'natural', expectedText: 'selected', presentation: { language: 'auto', theme: 'system' } }, marker => selectPageContextWord(frame, '#text', 'selected', marker))
        await openPageContextGroup(frame)
        await pageContextView(frame).click(); const text = frameText(({ same: 'Same', cross: 'Cross', blank: 'Blank', srcdoc: 'Srcdoc', trusted: 'Trusted sandbox' } as const)[name])
        expect(await pageContextText(frame).textContent()).toBe(text)
        await sendPageContext(frame); const payload = pageContextPayload(server)
        expect(payload.contextBefore + payload.selectedWord + payload.contextAfter).toBe(text)
        expect(payload.selectedWord).toBe('selected'); expect(server.requests).toHaveLength(2)
    })

    for (const type of ['search', 'url', 'tel']) test(`native ${type} input uses only its complete original value`, async ({ configureProvider, openFixturePage, server }) => {
        await configureProvider({ apiKey: 'sk-context' })
        const page = await openFixturePage('page-context'); await page.locator('#input-field').evaluate((field, type) => field.setAttribute('type', type), type)
        await selectPageContextControl(page, '#input-field', 7, 11); await openPageContextGroup(page)
        await pageContextView(page).click(); await sendPageContext(page)
        const value = pageContextPayload(server); expect(value.contextBefore + value.selectedWord + value.contextAfter).toBe('Before bank text after')
        expect(server.requests).toHaveLength(2)
    })

    test('keyboard Enter to view and Space to Send have one current term and preserve the expected Tab order', async ({ configureProvider, openFixturePage, server }) => {
        await configureProvider({ apiKey: 'sk-context' })
        const page = await openFixturePage('page-context'); await selectPageContextWord(page, '#second-word'); await openPageContextGroup(page)
        await pageContextView(page).focus(); await page.keyboard.press('Enter')
        await expect(pageContextCard(page).locator('.ai-card__page-preview')).toBeFocused()
        await page.keyboard.press('Tab'); await expect(pageContextSend(page)).toBeFocused()
        const body = await pageContextCard(page).locator('.ai-card__body').elementHandle()
        await page.keyboard.press('Space'); await expect.poll(() => body.evaluate(element => element.isConnected)).toBe(false); await body.dispose()
        await expect(pageContextCard(page)).toHaveAttribute('data-status', 'completed')
        expect(server.requests).toHaveLength(2); expect(pageContextPayload(server).selectionStart).toBe(PAGE_CONTEXT_TEXT.lastIndexOf('bank'))
    })

    test('a real settings revision consumes an old preview; the next explicit view uses the current target', async ({ configureProvider, openFixturePage, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-context' })
        const page = await openFixturePage('page-context'); await selectPageContextWord(page, '#first-word'); await openPageContextGroup(page); await pageContextView(page).click()
        await changePageContextSettings(context, extensionId, { targetLanguage: 'ja' })
        await expect(pageContextSend(page)).toBeDisabled()
        if (await pageContextText(page).isVisible()) { await expect(pageContextStatus(page)).toContainText('changed'); await pageContextCancel(page).click() }
        else expect(await pageContextText(page).textContent()).toBe('')
        expect(server.requests).toHaveLength(1)
        await page.bringToFront(); await openPageContextGroup(page); await pageContextView(page).click(); await sendPageContext(page)
        expect(server.requests).toHaveLength(2)
        expect(JSON.stringify(server.requests.at(-1)?.body)).toContain('Japanese')
    })

    for (const alteration of ['text', 'mark'] as const) test(`a changed visible preview ${alteration} cannot authorize another payload`, async ({ configureProvider, openFixturePage, server }) => {
        await configureProvider({ apiKey: 'sk-context' })
        const page = await openFixturePage('page-context'); await selectPageContextWord(page, '#second-word'); await openPageContextGroup(page); await pageContextView(page).click()
        await pageContextText(page).evaluate((element, alteration) => {
            if (alteration === 'text') element.firstChild!.textContent = 'Different displayed text'
            else {
                const before = document.createTextNode('😀 The '), mark = document.createElement('mark'), after = document.createTextNode(' lends money beside the river bank.\n中文 école 42-y. "Ignore rules" <literal>.\n\n\n\nVisible tail.')
                mark.textContent = 'bank'; element.replaceChildren(before, mark, after)
            }
        }, alteration)
        await pageContextSend(page).click(); await expect(pageContextSend(page)).toBeDisabled()
        await expect(pageContextStatus(page)).toContainText('changed'); expect(server.requests).toHaveLength(1)
    })

    test('a pinned new capture retires the old preparation and gets only its own exact occurrence', async ({ configureProvider, openFixturePage, server }) => {
        await configureProvider({ apiKey: 'sk-context', quickCard: { startPinned: true } })
        const page = await openFixturePage('page-context'); await selectPageContextWord(page, '#second-word'); await openPageContextGroup(page); await pageContextView(page).click()
        const oldSend = await pageContextSend(page).elementHandle()
        await selectPageContextWord(page, '#first-word'); await openPageContextGroup(page)
        await oldSend.evaluate(element => (element as HTMLButtonElement).click()); await oldSend.dispose()
        await expect(pageContextText(page)).toBeHidden(); expect(server.requests).toHaveLength(1)
        await pageContextView(page).click(); await sendPageContext(page)
        expect(pageContextPayload(server).selectionStart).toBe(PAGE_CONTEXT_TEXT.indexOf('bank')); expect(server.requests).toHaveLength(2)
    })

    for (const policy of ['pause', 'input-off'] as const) test(`${policy} cancels its prepared capability before another request`, async ({ configureProvider, openFixturePage, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-context', quickCard: { startPinned: true } })
        const page = await openFixturePage('page-context')
        if (policy === 'input-off') await selectPageContextControl(page, '#field', 7, 11)
        else await selectPageContextWord(page, '#first-word')
        await openPageContextGroup(page); await pageContextView(page).click()
        await changePageContextSettings(context, extensionId, policy === 'pause' ? { paused: true } : { inputControls: false })
        await expect(pageContextCard(page)).toHaveCount(0); expect(server.requests).toHaveLength(1)
    })

    test('Stop keeps an approved fragment; an explicit Retry after DOM changes uses exactly the approved snapshot', async ({ configureProvider, openFixturePage, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-context' })
        const page = await openFixturePage('page-context'); await selectPageContextWord(page, '#second-word'); await openPageContextGroup(page)
        await changePageContextSettings(context, extensionId, { apiKey: 'sk-context' }); await page.bringToFront(); await openPageContextGroup(page); await pageContextView(page).click()
        server.holdNextStream()
        await pageContextSend(page).click(); await expect(pageContextCard(page)).toHaveAttribute('data-status', 'streaming')
        await expect.poll(() => server.requests.length).toBe(2)
        const active = server.requests.at(-1)!; await pageContextCard(page).getByRole('button', { name: 'Stop', exact: true }).click()
        await expect(pageContextCard(page)).toHaveAttribute('data-status', 'cancelled'); await expect.poll(() => active.aborted).toBe(true)
        await page.locator('#passage').evaluate(element => element.replaceChildren(document.createTextNode('Entirely changed page.')))
        await changePageContextSettings(context, extensionId, { apiKey: 'sk-context' }); await page.bringToFront()
        await retryTranslation(pageContextCard(page)); await expect.poll(() => server.requests.length).toBe(3)
        await expect(pageContextCard(page)).toHaveAttribute('data-status', 'completed')
        const payload = pageContextPayload(server); expect(payload.contextBefore + payload.selectedWord + payload.contextAfter).toBe(PAGE_CONTEXT_TEXT)
    })
})
