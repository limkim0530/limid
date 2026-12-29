import type { Settings } from '@limid/contracts'
import type { BrowserContext, Page } from '@playwright/test'
import { chooseQuickAction, card, expect, selectControlText, stopExtensionWorker, test, trigger, retryTranslation } from '../fixtures/extension'
import { chooseQuickControlSource, chooseQuickSource } from '../fixtures/navigation'
import { quickSettingsOrder } from '../fixtures/quick-settings-order'
import { inlineDictionaryOutput } from '../fixtures/inline-speech-output'
import { recordContentSpeech } from '../fixtures/inline-speech'
import { expectQuickOriginal } from '../fixtures/quick-original'

const back = (page: Page) => card(page).getByRole('button', { name: 'Back', exact: true })
const forward = (page: Page) => card(page).getByRole('button', { name: 'Forward', exact: true })
const result = (page: Page) => card(page).locator('.ai-card__result')
async function inspector(context: BrowserContext, extensionId: string): Promise<Page> {
    const page = await context.newPage(); await page.goto(`chrome-extension://${extensionId}/options.html`); return page
}
async function data(page: Page) {
    return page.evaluate(async () => {
        const history: { payload: { items: unknown[] } } = await chrome.runtime.sendMessage({ version: 1, type: 'history.list', payload: { limit: 100 } })
        const vocabulary: { payload: { items: unknown[] } } = await chrome.runtime.sendMessage({ version: 1, type: 'vocabulary.list', payload: { limit: 100 } })
        return { local: await chrome.storage.local.get(null), session: await chrome.storage.session.get(null), history: history.payload.items, vocabulary: vocabulary.payload.items }
    })
}
async function completed(page: Page): Promise<string> {
    await expect(card(page)).toHaveAttribute('data-status', 'completed')
    // Plain text stands in until the Markdown renderer has loaded, which can be after the translation has completed.
    await expect(result(page).locator('.ai-markdown, .dictionary-result').first()).toBeAttached()
    return await result(page).textContent() ?? ''
}

test.describe('Quick task restoration in the final extension', () => {
    for (const layout of ['standard', 'compact'] as const) {
        test(`${layout} A/B restores both source and raw result without HTTP or persistence, then branches C`, async ({ configureProvider, openFixturePage, context, extensionId, server }) => {
            await configureProvider({ apiKey: 'sk-session', language: 'en', quickCard: { layout, startPinned: true } })
            const page = await openFixturePage('navigation-b'), storage = await inspector(context, extensionId)
            await chooseQuickSource(page, '#a'); const a = await completed(page)
            await chooseQuickSource(page, '#b'); const b = await completed(page)
            expect(a).not.toBe(b)
            const before = await data(storage), box = await card(page).boundingBox()
            await back(page).click(); await expect(result(page)).toHaveText(a)
            await expectQuickOriginal(card(page), 'Alpha task from the first selection.')
            await expect(card(page).locator('.ai-card__navigation')).toBeFocused()
            if (layout === 'compact') {
                const toggle = card(page).locator('.ai-card__layout')
                await toggle.click()
                await expect(card(page).locator('textarea')).toHaveValue('Alpha task from the first selection.')
                await toggle.click()
                await expect(card(page).locator('textarea')).toHaveCount(0)
            }
            await forward(page).click(); await expect(result(page)).toHaveText(b)
            await page.keyboard.press('Control+['); await expect(result(page)).toHaveText(a)
            await page.keyboard.press('Control+]'); await expect(result(page)).toHaveText(b)
            expect(await data(storage)).toEqual(before)
            expect(server.requests).toHaveLength(2)
            await expect(card(page).locator('.ai-card__result')).toHaveCount(1)
            const restoredBox = await card(page).boundingBox(), viewport = page.viewportSize()!
            expect(restoredBox).not.toBeNull()
            // Both historical layouts respect the 8px viewport margin.
            expect(restoredBox!.x).toBeCloseTo(Math.max(8, Math.min(box!.x, viewport.width - 8 - restoredBox!.width)), 0)
            expect(restoredBox!.y).toBeGreaterThanOrEqual(8)
            expect(restoredBox!.y + restoredBox!.height).toBeLessThanOrEqual(viewport.height - 7)
            await back(page).click(); await chooseQuickSource(page, '#c'); await completed(page)
            await expect(forward(page)).toHaveCount(0); expect(server.requests).toHaveLength(3)
            await back(page).click(); await expect(result(page)).toHaveText(a)
            await forward(page).click(); await expectQuickOriginal(card(page), 'Gamma task for the new branch.')
            await expect(result(page)).not.toHaveText(b)
        })
    }

    test('a live fragment is stopped and never resumed by restoration; only explicit Retry makes another request', async ({ configureProvider, openFixturePage, server }) => {
        await configureProvider({ apiKey: 'sk-ok', language: 'en', quickCard: { startPinned: true } })
        const page = await openFixturePage('navigation-b')
        await chooseQuickSource(page, '#a'); await completed(page)
        server.holdNextStream()
        await chooseQuickSource(page, '#b'); await expect(result(page)).toContainText('敏捷')
        await expect(card(page)).toHaveAttribute('data-status', 'streaming')
        await back(page).click(); await expect.poll(() => server.requests[1]?.aborted).toBe(true)
        await forward(page).click(); await expect(card(page)).toHaveAttribute('data-status', 'cancelled')
        await expect(result(page)).toContainText('敏捷'); expect(server.requests).toHaveLength(2)
        server.holdNextStream()
        await retryTranslation(card(page))
        await expect.poll(() => server.requests.length).toBe(3)
        await card(page).getByRole('button', { name: 'Stop', exact: true }).click()
        await expect(card(page)).toHaveAttribute('data-status', 'cancelled')
        await expect.poll(() => server.requests[2]?.aborted).toBe(true)
    })

    test('failed partial output and known truncation retain their own facts without replaying the Provider', async ({ configureProvider, openFixturePage, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-cut', language: 'en', quickCard: { startPinned: true } })
        const page = await openFixturePage('navigation-b'), storage = await inspector(context, extensionId)
        await chooseQuickSource(page, '#a'); await expect(card(page)).toHaveAttribute('data-status', 'failed')
        await chooseQuickSource(page, '#b'); await expect(card(page)).toHaveAttribute('data-status', 'failed')
        const before = await data(storage)
        await back(page).click(); await forward(page).click()
        await expect(card(page).locator('[data-code="STREAM_INTERRUPTED"]')).toBeVisible()
        await expect(result(page)).toContainText('敏捷')
        expect(server.requests).toHaveLength(2); expect(await data(storage)).toEqual(before)
        await storage.evaluate(async () => { const { settings }: { settings: Settings } = await chrome.storage.local.get('settings'); settings.providers[0]!.apiKey = 'sk-limit'; settings.revision += 1; await chrome.storage.local.set({ settings }) })
        await chooseQuickSource(page, '#c'); await completed(page)
        await back(page).click(); await forward(page).click()
        await expect(card(page).getByRole('status').filter({ hasText: "Stopped at the model's output limit" })).toBeVisible()
        expect(server.requests).toHaveLength(3)
    })

    test('same text from two controls remains two sources, and a restored result writes at the live caret through Retry and Action', async ({ configureProvider, openFixturePage, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-session', language: 'en', quickCard: { startPinned: true } })
        const storage = await inspector(context, extensionId)
        await storage.evaluate(async () => { const { settings }: { settings: Settings } = await chrome.storage.local.get('settings'); settings.vocabulary.dictionaryMode = false; settings.revision += 1; await chrome.storage.local.set({ settings }) })
        const page = await openFixturePage('navigation-b')
        for (const selector of ['#first', '#second']) { await chooseQuickControlSource(page, selector, 7, 22); await completed(page) }
        await expect(back(page)).toBeEnabled(); await back(page).click()
        // The card writes at the page's live caret, still the #second selection, whichever entry it shows.
        const replace = card(page).getByRole('button', { name: 'Write at cursor', exact: true })
        await expect(replace).toBeEnabled()
        await retryTranslation(card(page)); await expect.poll(() => server.requests.length).toBe(2); await completed(page)
        await expect(forward(page)).toBeEnabled(); await expect(replace).toBeEnabled()
        await chooseQuickAction(card(page), 'polish'); await expect.poll(() => server.requests.length).toBe(3); await completed(page)
        await expect(replace).toBeEnabled(); await expect(forward(page)).toHaveCount(0)
        await expect(page.locator('#first')).toHaveValue('Before editable phrase after'); await expect(page.locator('#second')).toHaveValue('Before editable phrase after')
        await replace.click(); await expect(card(page)).toHaveCount(0)
        await expect(page.locator('#first')).toHaveValue('Before editable phrase after'); await expect(page.locator('#second')).toHaveValue(/^Before (?!editable phrase after$)[\s\S]+ after$/)
    })

    test('a changed actual model Retry branches before one send and retains the old result behind Back', async ({ configureProvider, openFixturePage, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-session', language: 'en', quickCard: { startPinned: true } })
        const page = await openFixturePage('navigation-b'), storage = await inspector(context, extensionId)
        await chooseQuickSource(page, '#a'); const oldA = await completed(page)
        await chooseQuickSource(page, '#b'); await completed(page); await back(page).click()
        await storage.evaluate(async () => {
            const { settings }: { settings: Settings } = await chrome.storage.local.get('settings')
            const provider = settings.providers[0]!
            provider.models.push({ id: 'new-model', generationPreferences: { reasoning: { mode: 'provider-default' } } }); provider.defaultModelId = 'new-model'
            settings.translation.targetLanguage = 'ja'; settings.revision += 1; await chrome.storage.local.set({ settings })
        })
        await expect(card(page).getByText('Settings updated. Retry to use the latest configuration.', { exact: true })).toBeVisible()
        await retryTranslation(card(page))
        await expect.poll(() => server.requests.length).toBe(3); await completed(page)
        expect((server.requests[2]!.body as { model: string }).model).toBe('new-model')
        await expect(forward(page)).toHaveCount(0); await back(page).click(); await expect(result(page)).toHaveText(oldA)
        expect(server.requests).toHaveLength(3)
    })

    for (const outcome of ['success', 'failure'] as const) {
        test(`late ${outcome} defaults for B cannot execute or branch after B → A → B`, async ({ configureProvider, openFixturePage, extensionId, server }) => {
            await configureProvider({ apiKey: 'sk-session', language: 'en', quickCard: { startPinned: true } })
            const page = await openFixturePage('navigation-b'), control = await quickSettingsOrder(page, extensionId)
            try {
                await chooseQuickSource(page, '#a'); await completed(page)
                await control.holdGets(); await chooseQuickSource(page, '#b')
                await expect.poll(async () => (await control.state()).pendingGets.length).toBe(1)
                const id = (await control.state()).pendingGets[0]!
                await back(page).click(); await forward(page).click()
                await expect(card(page)).toHaveAttribute('data-status', 'cancelled')
                await control.release(id, outcome)
                expect(server.requests).toHaveLength(1)
                await expect(card(page)).toHaveAttribute('data-status', 'cancelled')
                expect((await control.state()).translationInputs).toHaveLength(1)
                expect((await control.state()).sendCounts['settings.projection.get']).toBe(2)
            } finally { await control.dispose() }
        })
    }

    for (const layout of ['standard', 'compact'] as const) {
        test(`${layout} cached 91 controls use original language, newest display and a fresh current reading owner`, async ({ configureProvider, openFixturePage, context, extensionId, server }) => {
            await configureProvider({ apiKey: 'sk-inline', language: 'en', quickCard: { layout, startPinned: true } })
            const storage = await inspector(context, extensionId)
            await storage.evaluate(async () => { const { settings }: { settings: Settings } = await chrome.storage.local.get('settings'); settings.translation = { autoTargets: { first: 'zh-Hans', second: 'en' }, sourceLanguage: 'fr', targetLanguage: 'ja' }; settings.revision += 1; await chrome.storage.local.set({ settings }) })
            const page = await openFixturePage('navigation-b'), speech = await recordContentSpeech(context, page, extensionId)
            try {
                await chooseQuickSource(page, '#word'); await completed(page)
                await expect(card(page).locator('.inline-speech')).toHaveCount(4)
                await card(page).locator('.inline-speech').first().click(); await expect.poll(async () => (await speech.calls()).length).toBe(1)
                await chooseQuickSource(page, '#b'); await completed(page)
                expect((await speech.calls())[0]!.cancelled).toBe(true)
                await storage.evaluate(async () => { const { settings }: { settings: Settings } = await chrome.storage.local.get('settings'); settings.speech.rate = 2; settings.rendering.markdown = false; settings.translation.sourceLanguage = 'en'; settings.revision += 1; await chrome.storage.local.set({ settings }) })
                await expect(card(page).getByText('Settings updated. Retry to use the latest configuration.', { exact: true })).toBeVisible()
                const before = await data(storage)
                await back(page).click(); await expect(card(page).locator('.inline-speech')).toHaveCount(4)
                await expect(card(page).locator('.dictionary-term')).toHaveText('serendipity')
                await expect(card(page).locator('.dictionary-examples > div')).toHaveCount(3)
                await expect(card(page).locator('.dictionary-etymology')).toContainText('From an older name for an island.')
                expect((await speech.calls()).length).toBe(1)
                await card(page).locator('.inline-speech').first().click(); await expect.poll(async () => (await speech.calls()).length).toBe(2)
                expect((await speech.calls())[1]).toMatchObject({ text: 'serendipity', lang: 'fr-FR', rate: 2 })
                await speech.finish(0, 'network'); await expect(card(page).locator('.inline-speech').first()).toHaveAttribute('aria-pressed', 'true')
                expect(await data(storage)).toEqual(before); expect(server.requests).toHaveLength(2)
                if (layout === 'compact') await card(page).getByRole('button', { name: 'Show the full card', exact: true }).click()
                await context.grantPermissions(['clipboard-read', 'clipboard-write']); await page.bringToFront()
                await card(page).getByRole('button', { name: 'Copy', exact: true }).click()
                expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(process.platform === 'win32' ? inlineDictionaryOutput().replaceAll('\n', '\r\n') : inlineDictionaryOutput())
            } finally { await speech.dispose() }
        })
    }

    test('policy closes a cached control view, close discards the stack, and Worker stop preserves a still-open card cache', async ({ configureProvider, openFixturePage, context, extensionId, serviceWorker, server }) => {
        await configureProvider({ apiKey: 'sk-session', language: 'en', quickCard: { startPinned: true } })
        const page = await openFixturePage('navigation-b'), storage = await inspector(context, extensionId)
        await selectControlText(page, '#first', 7, 22); await trigger(page).click(); await completed(page)
        await chooseQuickSource(page, '#b'); await completed(page); await back(page).click()
        await storage.evaluate(async () => { const { settings }: { settings: Settings } = await chrome.storage.local.get('settings'); settings.selection.inputControls = false; settings.revision += 1; await chrome.storage.local.set({ settings }) })
        await expect(card(page)).toHaveCount(0)
        await chooseQuickSource(page, '#a'); const a = await completed(page)
        await expect(back(page)).toHaveCount(0); await chooseQuickSource(page, '#b'); await completed(page)
        await stopExtensionWorker(context, serviceWorker, page)
        await back(page).click(); await expect(result(page)).toHaveText(a)
        expect(server.requests).toHaveLength(3)
        await card(page).locator('.ai-card__header').getByRole('button', { name: 'Close', exact: true }).click()
        await chooseQuickSource(page, '#c'); await expect(back(page)).toHaveCount(0)
    })
})
