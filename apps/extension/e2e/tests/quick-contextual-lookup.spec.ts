import { chooseBackupFile } from '../fixtures/page-controls'
import { lookupPreferences } from '../fixtures/automatic-contextual-lookup'
import { openGeneralGroup } from '../fixtures/options-navigation'
import { restoreSavedRecord } from '../fixtures/panel-records'
import type { HistoryItemV1, Locale, Settings, VocabularyItemV1 } from '@limid/contracts'
import type { BrowserContext, Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { chooseQuickAction, card, expect, keepPanelInTab, resizeViewport, stopExtensionWorker, test, trigger, retryTranslation } from '../fixtures/extension'
import { chooseQuickControlSource, chooseQuickSource, sideButton } from '../fixtures/navigation'
import { clickQuickBranch, mouseSelectQuickWord, quickLookupButton, quickLookupWorld, quickOriginal, QUICK_CONTEXT_SOURCE, selectQuickOriginal } from '../fixtures/quick-contextual-lookup'
import { quickMessages } from '../../src/i18n/messages/quick'
import { contextualLookupText } from '../../src/features/contextual-lookup/contextual-lookup-messages'
import type { FixtureServer } from '../fixtures/fixture-server'
import { quickCopyFeedback } from '../fixtures/quick-copy-feedback'
import { quickSettingsOrder } from '../fixtures/quick-settings-order'
import { recordContentSpeech } from '../fixtures/inline-speech'

const result = (page: Page) => card(page).locator('.ai-card__result')
const secondStart = QUICK_CONTEXT_SOURCE.lastIndexOf('bank')
const button = (page: Page, name: string) => card(page).getByRole('button', { name, exact: true })
const navigation = (page: Page, direction: -1 | 1, locale: Locale = 'en') => button(page, quickMessages[locale][direction === -1 ? 'session.back' : 'session.forward'])
async function completed(page: Page): Promise<string> {
    await expect(card(page)).toHaveAttribute('data-status', 'completed')
    // Compare the final visible format: plain text stands in until the Markdown renderer has loaded, which can be after
    // the translation has completed, and the renderer then enhances its math host.
    await expect(result(page).locator('.ai-markdown, .dictionary-result').first()).toBeAttached()
    if (await result(page).locator('.ai-math').count()) await expect(result(page).locator('.ai-math').first()).toHaveAttribute('data-enhanced', 'math')
    return await result(page).textContent() ?? ''
}
async function inspector(context: BrowserContext, extensionId: string): Promise<Page> { const page = await context.newPage(); await page.goto(`chrome-extension://${extensionId}/options.html`); return page }
async function data(page: Page) {
    return page.evaluate(async () => {
        const history: { payload: { items: HistoryItemV1[] } } = await chrome.runtime.sendMessage({ version: 1, type: 'history.list', payload: { limit: 100 } })
        const vocabulary: { payload: { items: VocabularyItemV1[] } } = await chrome.runtime.sendMessage({ version: 1, type: 'vocabulary.list', payload: { limit: 100 } })
        return { history: history.payload.items, vocabulary: vocabulary.payload.items, local: await chrome.storage.local.get(null), session: await chrome.storage.session.get(null) }
    })
}
const strings = (value: unknown): string[] => typeof value === 'string' ? [value] : value && typeof value === 'object' ? Object.values(value).flatMap(strings) : []
function request(server: FixtureServer, start: number, end: number, text = QUICK_CONTEXT_SOURCE) {
    const user = strings(server.requests.at(-1)?.body).filter(value => value.startsWith('{"contextBefore":'))
    expect(user).toHaveLength(1)
    expect(JSON.parse(user[0]!) as unknown).toEqual({ contextBefore: text.slice(0, start), selectedWord: text.slice(start, end), contextAfter: text.slice(end), selectionStart: start, selectionEnd: end })
}
async function lookup(page: Page, start = 4, end = 8) { await selectQuickOriginal(page, start, end); await expect(quickLookupButton(page)).toBeEnabled(); await clickQuickBranch(page, quickLookupButton(page)); return completed(page) }

test.describe('Quick explicit contextual lookup', () => {
    for (const variant of [
        { locale: 'en', theme: 'light', width: 1024, layout: 'standard', large: false },
        { locale: 'en', theme: 'dark', width: 320, layout: 'compact', large: true },
        { locale: 'zh-CN', theme: 'light', width: 340, layout: 'compact', large: true },
        { locale: 'zh-CN', theme: 'dark', width: 1024, layout: 'standard', large: false },
    ] as const) {
        test(`native readonly selection and both occurrences preserve their own results in ${variant.locale}/${variant.theme}/${variant.layout}`, async ({ configureProvider, openFixturePage, context, extensionId, server }, testInfo) => {
            await configureProvider({ apiKey: 'sk-context', language: variant.locale, theme: variant.theme, quickCard: { layout: variant.layout, startPinned: true } })
            const storage = await inspector(context, extensionId)
            if (variant.large) await storage.evaluate(async () => { const { settings }: { settings: Settings } = await chrome.storage.local.get('settings'); settings.appearance.fontSize = 'large'; settings.appearance.density = 'compact'; settings.revision += 1; await chrome.storage.local.set({ settings }) })
            const page = await openFixturePage('quick-contextual'); await resizeViewport(page, { width: variant.width, height: 800 })
            await chooseQuickSource(page, '#source'); const parent = await completed(page)
            const t = quickMessages[variant.locale]
            if (variant.layout === 'compact') { await button(page, t['card.expand']).click(); expect(server.requests).toHaveLength(1) }
            await expect(quickOriginal(page)).toHaveAttribute('readonly', '')
            await expect(quickOriginal(page)).toHaveValue(QUICK_CONTEXT_SOURCE)
            await selectQuickOriginal(page, 4, 8)
            await expect(quickLookupButton(page)).toBeEnabled()
            const before = await data(storage)
            expect(server.requests).toHaveLength(1)
            await page.keyboard.press('Tab'); await expect(card(page).locator('.lookup-translate')).toBeFocused(); await page.keyboard.press('Tab'); await expect(quickLookupButton(page)).toBeFocused()
            const previousBody = await card(page).locator('.ai-card__body').elementHandle()
            try {
                await page.keyboard.press('Enter')
                await expect.poll(() => previousBody.evaluate(element => element.isConnected)).toBe(false)
            } finally { await previousBody?.dispose() }
            await completed(page)
            request(server, 4, 8)
            const first = await result(page).textContent()
            const identity = card(page).locator('.ai-card__lookup-identity')
            await expect(identity.locator('.ai-card__lookup-term')).toContainText('bank')
            const termBox = (await identity.locator('.ai-card__lookup-term').boundingBox())!
            const identityActionsBox = (await identity.locator('.ai-card__actions').boundingBox())!
            if (identityActionsBox.y < termBox.y + termBox.height - 0.05) {
                expect(termBox.x + termBox.width).toBeLessThanOrEqual(identityActionsBox.x + 0.05)
            } else {
                expect(identityActionsBox.y).toBeGreaterThanOrEqual(termBox.y + termBox.height - 0.05)
            }
            const identityButtons = await identity.locator('button').evaluateAll(nodes => nodes.filter(node => node.checkVisibility()).map(node => node.getBoundingClientRect().height))
            expect(identityButtons.every(height => height >= 28)).toBe(true)
            await expect(card(page)).toHaveAttribute('data-layout', 'standard')
            await navigation(page, -1, variant.locale).click(); await expect(result(page)).toHaveText(parent)
            await expect(card(page).locator('.ai-card__navigation')).toBeFocused()
            const lastStart = QUICK_CONTEXT_SOURCE.lastIndexOf('bank')
            const last = await lookup(page, lastStart, lastStart + 4); request(server, lastStart, lastStart + 4)
            expect(last).not.toBe(first)
            await navigation(page, -1, variant.locale).click(); await expect(result(page)).toHaveText(parent)
            await navigation(page, 1, variant.locale).click(); await expect(result(page)).toHaveText(last)
            const current = await data(storage)
            expect(current.history).toHaveLength(3)
            expect(current.history.filter(item => item.contextualLookup).map(item => item.contextualLookup?.start).sort((a, b) => a! - b!)).toEqual([4, lastStart])
            expect(current.history.every(item => item.text === QUICK_CONTEXT_SOURCE && item.surface === 'quick')).toBe(true)
            expect(current.vocabulary).toEqual(before.vocabulary)
            const cached = await data(storage)
            await sideButton(page, result(page), 3); await sideButton(page, result(page), 4)
            expect(await data(storage)).toEqual(cached); expect(server.requests).toHaveLength(3)
            await quickOriginal(page).focus(); await page.keyboard.press('Control+['); await expect(result(page)).toHaveText(last)
            const metrics = await card(page).evaluate(element => ({ width: innerWidth, boxWidth: element.getBoundingClientRect().width, scroll: element.scrollWidth,
                targets: [...element.querySelectorAll('.ai-card__lookup button')].filter(node => node.checkVisibility()).map(node => node.getBoundingClientRect().height) }))
            expect(metrics.scroll).toBeLessThanOrEqual(metrics.boxWidth + 1)
            expect(metrics.targets.every(height => height >= 28)).toBe(true)
            await page.screenshot({ path: testInfo.outputPath('current-context.png') })
        })
    }

    for (const locale of ['zh-CN', 'en'] as const) test(`long term copy and full text tools in ${locale}`, async ({ configureProvider, openFixturePage, extensionId, server }, info) => {
        const zh = locale === 'zh-CN', term = 'Original 2D gpy '.repeat(6).trim(), t = quickMessages[locale]
        await configureProvider({ apiKey: 'sk-context', language: locale, theme: zh ? 'light' : 'dark', fontSize: zh ? 'default' : 'large' })
        const page = await openFixturePage('quick-contextual'), copy = await quickCopyFeedback(page, extensionId)
        await resizeViewport(page, { width: zh ? 380 : 320, height: 820 })
        await page.evaluate(() => { document.documentElement.style.width = `${innerWidth - .375}px` })
        await page.locator('#source').evaluate((node, term) => { node.textContent = term + ' in context.' }, term)
        await chooseQuickSource(page, '#source'); await completed(page)
        await lookup(page, 0, term.length)
        const root = card(page), original = root.locator('.ai-card__original-tools'), identity = root.locator('.ai-card__lookup-identity')
        const full = original.getByRole('button', { name: t['lookup.full'], exact: true })
        const selected = identity.getByTitle(t['lookup.copy'])
        await expect(selected).toHaveAccessibleName(t['lookup.copy'])
        await expect(root.locator('.ai-card__lookup-term').first()).toContainText(term)
        await full.click({ trial: true }); await selected.click({ trial: true })
        const row = (await original.boundingBox())!, box = (await full.boundingBox())!
        expect(Math.abs(row.x + row.width - box.x - box.width)).toBeLessThan(.05)
        const originalCopy = original.getByTitle(t['card.copyOriginal']), originalSpeaker = original.getByTitle(t['card.readOriginal'])
        const lookupSpeaker = identity.getByTitle(contextualLookupText(locale, 'listen')), primaryCopy = root.locator('.ai-card__primary-actions').getByTitle(t['card.copyTranslation'])
        const [origCopyBox, origCopySvg, lookupCopyBox, lookupCopySvg, origSpeakBox, origSpeakSvg, lookupSpeakBox, lookupSpeakSvg, primaryCopyBox] = await Promise.all([
            originalCopy.boundingBox(), originalCopy.locator('svg').boundingBox(),
            selected.boundingBox(), selected.locator('svg').boundingBox(),
            originalSpeaker.boundingBox(), originalSpeaker.locator('svg').boundingBox(),
            lookupSpeaker.boundingBox(), lookupSpeaker.locator('svg').boundingBox(),
            primaryCopy.boundingBox(),
        ])
        expect(Math.abs(origCopyBox!.x - lookupCopyBox!.x)).toBeLessThan(.05)
        expect(Math.abs(origCopyBox!.width - lookupCopyBox!.width)).toBeLessThan(.05)
        expect(Math.abs(origCopySvg!.x - lookupCopySvg!.x)).toBeLessThan(.05)
        expect(Math.abs(origSpeakBox!.x - lookupSpeakBox!.x)).toBeLessThan(.05)
        expect(Math.abs(origSpeakBox!.width - lookupSpeakBox!.width)).toBeLessThan(.05)
        expect(Math.abs(origSpeakSvg!.x - lookupSpeakSvg!.x)).toBeLessThan(.05)
        // Inset source card adds 12px margin + 1px border, with 6px vs 10px icon offset => 9px horizontal inset from footer actions.
        expect(Math.abs((lookupCopyBox!.x - primaryCopyBox!.x) - 9)).toBeLessThan(.05)
        expect(await root.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1)
        await page.screenshot({ path: info.outputPath('lookup.png') })
        await selected.press('Enter')
        await expect(selected).toHaveAccessibleName(t['lookup.copied'])
        expect((await copy.state()).copies).toMatchObject([{ text: term, native: 'success' }])
        expect(server.requests).toHaveLength(2)
        await copy.restore()
    })

    test('native mouse selection, raw Copy and collection use the completed word rather than a new candidate', async ({ configureProvider, openFixturePage, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-context', language: 'en', quickCard: { startPinned: true } })
        const page = await openFixturePage('quick-contextual'), storage = await inspector(context, extensionId)
        await chooseQuickSource(page, '#source'); await completed(page)
        await mouseSelectQuickWord(page); expect(server.requests).toHaveLength(1)
        await clickQuickBranch(page, quickLookupButton(page)); await completed(page); request(server, 4, 8)
        const start = QUICK_CONTEXT_SOURCE.indexOf('money'); await selectQuickOriginal(page, start, start + 5)
        await context.grantPermissions(['clipboard-read', 'clipboard-write']); await page.bringToFront()
        await button(page, 'Copy').click()
        const stored = (await data(storage)).history.find(item => item.contextualLookup?.start === 4)!
        expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(process.platform === 'win32' ? stored.result.replaceAll('\n', '\r\n') : stored.result)
        await button(page, 'Save word').click(); await expect(button(page, 'Saved')).toBeVisible()
        expect((await data(storage)).vocabulary[0]).toMatchObject({ term: 'bank', description: stored.result, reviewCount: 0 })
        await retryTranslation(card(page)); await expect.poll(() => server.requests.length).toBe(3); await completed(page)
        await expect.poll(async () => (await data(storage)).vocabulary[0]?.reviewCount).toBe(1)
        expect(server.requests).toHaveLength(3)
        await navigation(page, -1).click(); expect((await data(storage)).vocabulary[0]?.reviewCount).toBe(1)
    })

    test('a new term after Back removes forward and Full Translate reuses the ordinary result', async ({ configureProvider, openFixturePage, server }) => {
        await configureProvider({ apiKey: 'sk-context', language: 'en', quickCard: { startPinned: true } })
        const page = await openFixturePage('quick-contextual')
        await chooseQuickSource(page, '#source'); const parent = await completed(page)
        const first = await lookup(page)
        await lookup(page, secondStart, secondStart + 4)
        await navigation(page, -1).click(); await expect(result(page)).toHaveText(first)
        const money = await lookup(page, 15, 20)
        await expect(navigation(page, 1)).toHaveCount(0); request(server, 15, 20)
        await expect(card(page).locator('.ai-card__lookup-term').first()).toContainText('money')
        await clickQuickBranch(page, button(page, 'Translate full text')); await completed(page)
        expect(server.requests).toHaveLength(4)
        await navigation(page, -1).click(); await expect(result(page)).toHaveText(money)
        await navigation(page, -1).click(); await expect(result(page)).toHaveText(first)
        await navigation(page, -1).click(); await expect(result(page)).toHaveText(parent)
        expect(server.requests).toHaveLength(4)
    })

    for (const outcome of ['success', 'failure'] as const) {
        test(`late ${outcome} settings cannot start context after Back/Forward and context transfer waits for preflight`, async ({ configureProvider, openFixturePage, extensionId, server }) => {
            await configureProvider({ apiKey: 'sk-context', language: 'en', quickCard: { startPinned: true } })
            const page = await openFixturePage('quick-contextual'), control = await quickSettingsOrder(page, extensionId)
            try {
                await chooseQuickSource(page, '#source'); const parent = await completed(page)
                await control.holdGets(); await selectQuickOriginal(page, 4, 8); await clickQuickBranch(page, quickLookupButton(page))
                await expect.poll(async () => (await control.state()).pendingGets.length).toBe(1)
                const id = (await control.state()).pendingGets[0]!
                await expect(button(page, 'Open in side panel')).toBeDisabled()
                await expect(quickLookupButton(page)).toBeDisabled()
                await navigation(page, -1).click(); await expect(result(page)).toHaveText(parent)
                await navigation(page, 1).click(); await expect(card(page)).toHaveAttribute('data-status', 'cancelled')
                await control.release(id, outcome)
                expect(server.requests).toHaveLength(1)
                expect((await control.state()).sendCounts['settings.projection.get']).toBe(2)
                await retryTranslation(card(page)); await completed(page)
                expect(server.requests).toHaveLength(2); request(server, 4, 8)
            } finally { await control.dispose() }
        })
    }

    test('a slow context retains its stopped fragment/range and only explicit Retry can restart it', async ({ configureProvider, openFixturePage, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-context', language: 'en', quickCard: { startPinned: true } })
        const page = await openFixturePage('quick-contextual'), storage = await inspector(context, extensionId)
        await chooseQuickSource(page, '#source'); const parent = await completed(page)
        server.holdNextStream()
        await selectQuickOriginal(page, 4, 8); await clickQuickBranch(page, quickLookupButton(page))
        await expect(card(page)).toHaveAttribute('data-status', 'streaming'); await expect(result(page)).toContainText('Meaning')
        await button(page, 'Stop').click(); await expect(card(page)).toHaveAttribute('data-status', 'cancelled')
        await expect.poll(() => server.requests[1]?.aborted).toBe(true)
        const fragment = await result(page).textContent(), before = await data(storage)
        await navigation(page, -1).click(); await expect(result(page)).toHaveText(parent)
        await navigation(page, 1).click(); await expect(result(page)).toHaveText(fragment ?? '')
        expect(await data(storage)).toEqual(before); expect(server.requests).toHaveLength(2)
        const release = server.holdNextStream()
        try {
            await retryTranslation(card(page)); await expect.poll(() => server.requests.length).toBe(3)
            await expect(card(page)).toHaveAttribute('data-status', 'streaming')
            request(server, 4, 8)
            await navigation(page, -1).click(); await expect.poll(() => server.requests[2]?.aborted).toBe(true)
        } finally { release() }
        expect((await data(storage)).history).toHaveLength(1)
    })

    for (const protocol of ['openai-chat', 'openai-responses', 'anthropic-messages', 'gemini-generate-content'] as const) {
        test(`trusted Quick sends the exact original occurrence through ${protocol}`, async ({ configureProvider, openFixturePage, context, extensionId, server }) => {
            await configureProvider({ apiKey: 'sk-ok', protocol, language: 'en', quickCard: { startPinned: true } })
            const page = await openFixturePage('quick-contextual'), storage = await inspector(context, extensionId)
            await chooseQuickSource(page, '#source'); await completed(page)
            await lookup(page, secondStart, secondStart + 4)
            request(server, secondStart, secondStart + 4)
            expect(server.requests).toHaveLength(2)
            expect((await data(storage)).history.find(item => item.contextualLookup)?.surface).toBe('quick')
        })
    }

    test('a Polish control parent keeps its raw result while context Retry adopts the latest target/model once', async ({ configureProvider, openFixturePage, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-context', language: 'en', quickCard: { startPinned: true } })
        const page = await openFixturePage('quick-contextual'), storage = await inspector(context, extensionId)
        await chooseQuickControlSource(page, '#field', 0, QUICK_CONTEXT_SOURCE.length); await completed(page)
        await chooseQuickAction(card(page), 'polish'); const parent = await completed(page)
        await lookup(page)
        const first = await result(page).textContent()
        await storage.evaluate(async () => {
            const { settings }: { settings: Settings } = await chrome.storage.local.get('settings'), provider = settings.providers[0]!
            provider.models.push({ id: 'new-model', generationPreferences: { reasoning: { mode: 'provider-default' } } }); provider.defaultModelId = 'new-model'
            settings.translation = { autoTargets: { first: 'zh-Hans', second: 'en' }, sourceLanguage: 'en', targetLanguage: 'ja' }; settings.revision += 1; await chrome.storage.local.set({ settings })
        })
        await expect(card(page).getByText('Settings updated. Retry to use the latest configuration.', { exact: true })).toBeVisible()
        await retryTranslation(card(page))
        // Retry keeps the previous completed result while reading the current settings.
        await expect.poll(() => server.requests.length).toBe(4)
        await completed(page); request(server, 4, 8)
        expect(server.requests.at(-1)?.body).toMatchObject({ model: 'new-model' })
        const current = (await data(storage)).history.find(item => item.contextualLookup && item.targetLanguage === 'ja')!
        expect(current.actionId).toBe('translate')
        await navigation(page, -1).click(); await expect(result(page)).toHaveText(first ?? '')
        await navigation(page, -1).click(); await expect(result(page)).toHaveText(parent)
        await expect(card(page).locator('.ai-card__picker')).toHaveAttribute('data-value', 'polish')
        expect(server.requests).toHaveLength(4)
    })

    test('keyboard select-all, whitespace, punctuation and composition never query; Tab and local brackets keep their meanings', async ({ configureProvider, openFixturePage, server }) => {
        await configureProvider({ apiKey: 'sk-context', language: 'en', quickCard: { startPinned: true } })
        const page = await openFixturePage('quick-contextual')
        await chooseQuickSource(page, '#source'); await completed(page)
        await quickOriginal(page).focus(); await page.keyboard.press('Control+A'); await expect(quickLookupButton(page)).toBeDisabled()
        for (const [start, end] of [[3, 4], [QUICK_CONTEXT_SOURCE.length - 1, QUICK_CONTEXT_SOURCE.length], [8, 8]]) { await selectQuickOriginal(page, start!, end!); await expect(quickLookupButton(page)).toBeDisabled() }
        await selectQuickOriginal(page, 4, 8); await expect(quickLookupButton(page)).toBeEnabled()
        await quickOriginal(page).dispatchEvent('compositionstart', { data: 'controlled IME' })
        await expect(quickLookupButton(page)).toBeDisabled(); await expect(button(page, 'Translate again')).toBeDisabled()
        await quickOriginal(page).dispatchEvent('compositionend', { data: 'controlled IME' }); await expect(quickLookupButton(page)).toBeDisabled()
        await selectQuickOriginal(page, 4, 8); await page.keyboard.press('Control+Enter')
        expect(server.requests).toHaveLength(1)
        await page.keyboard.press('Control+['); expect(server.requests).toHaveLength(1)
        await page.keyboard.press('Tab'); await expect(card(page).locator('.lookup-translate')).toBeFocused(); await page.keyboard.press('Tab'); await expect(quickLookupButton(page)).toBeFocused()
        await page.keyboard.press('Enter')
        await expect.poll(() => server.requests.length).toBe(2)
        await completed(page)
        request(server, 4, 8)
    })

    test('own readonly selections never become webpage automatic tasks or triggers', async ({ configureProvider, openFixturePage, server }) => {
        await configureProvider({ apiKey: 'sk-context', language: 'en', autoOpen: true, quickCard: { startPinned: true } })
        const page = await openFixturePage('quick-contextual')
        await page.locator('#source').click({ clickCount: 3 }); await completed(page)
        await mouseSelectQuickWord(page)
        await selectQuickOriginal(page, 15, 20)
        await expect(trigger(page)).toHaveCount(0)
        expect(server.requests).toHaveLength(1)
        await clickQuickBranch(page, quickLookupButton(page)); await completed(page)
        request(server, 15, 20); expect(server.requests).toHaveLength(2)
    })

    test('saved auto-read is shared, one per accepted attempt, and shares its reader with original/result inline controls', async ({ configureProvider, openFixturePage, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-inline', language: 'en', quickCard: { startPinned: true } })
        const page = await openFixturePage('quick-contextual'), storage = await inspector(context, extensionId), speech = await recordContentSpeech(context, page, extensionId)
        try {
            await chooseQuickSource(page, '#source'); await completed(page)
            const preference = lookupPreferences(context)
            await preference.update({ readLookupAloud: true }); expect(await speech.calls()).toHaveLength(0)
            await lookup(page); await expect.poll(async () => (await speech.calls()).length).toBe(1)
            expect((await speech.calls())[0]).toMatchObject({ text: 'bank', lang: 'en-US' })
            await expect(card(page).locator('.inline-speech')).toHaveCount(4)
            await button(page, 'Stop reading selected word').click(); expect((await speech.calls())[0]?.cancelled).toBe(true)
            await button(page, 'Read selected word').click(); await preference.update({ readLookupAloud: false }); expect((await speech.calls())[1]?.cancelled).toBe(false)
            await button(page, 'Listen to original').click(); expect((await speech.calls())[2]?.text).toBe(QUICK_CONTEXT_SOURCE)
            await card(page).locator('.inline-speech').first().click(); expect((await speech.calls())[3]?.text).toBe('bank')
            await speech.finish(0, 'network'); await expect(card(page).locator('.inline-speech').first()).toHaveAttribute('aria-pressed', 'true')
            const before = await data(storage)
            await navigation(page, -1).click(); expect((await speech.calls())[3]?.cancelled).toBe(true)
            await navigation(page, 1).click(); expect(await speech.calls()).toHaveLength(4); expect(await data(storage)).toEqual(before)
            await retryTranslation(card(page))
            // The restored result stays completed while Retry reads settings; wait for this attempt first.
            await expect.poll(() => server.requests.length).toBe(3)
            await completed(page); expect(await speech.calls()).toHaveLength(4)
            await card(page).locator('.ai-card__header').getByRole('button', { name: 'Close', exact: true }).click()
            await chooseQuickSource(page, '#source'); await completed(page); await expect(card(page).getByRole('checkbox')).toHaveCount(0)
            expect(server.requests).toHaveLength(3)
        } finally { await speech.dispose() }
    })

    test('a contextual lookup hides writing; Back and Retry write the translation at the kept caret', async ({ configureProvider, openFixturePage, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-context', language: 'en', quickCard: { startPinned: true } })
        const page = await openFixturePage('quick-contextual'), storage = await inspector(context, extensionId)
        await chooseQuickControlSource(page, '#field', 0, QUICK_CONTEXT_SOURCE.length); await completed(page)
        await expect(button(page, 'Write at cursor')).toBeEnabled()
        await lookup(page)
        await expect(button(page, 'Write at cursor')).toHaveCount(0)
        await navigation(page, -1).click(); await expect(button(page, 'Write at cursor')).toBeEnabled()
        await retryTranslation(card(page)); await expect.poll(() => server.requests.length).toBe(3); await completed(page); await expect(button(page, 'Write at cursor')).toBeEnabled()
        await expect(page.locator('#field')).toHaveValue(QUICK_CONTEXT_SOURCE)
        await button(page, 'Write at cursor').click(); await expect(card(page)).toHaveCount(0)
        await expect(page.locator('#field')).not.toHaveValue(QUICK_CONTEXT_SOURCE)
        expect(server.requests).toHaveLength(3)
        await page.locator('#field').fill(QUICK_CONTEXT_SOURCE)
        await chooseQuickControlSource(page, '#field', 0, QUICK_CONTEXT_SOURCE.length); await completed(page); await lookup(page)
        await storage.evaluate(async () => { const { settings }: { settings: Settings } = await chrome.storage.local.get('settings'); settings.selection.inputControls = false; settings.revision += 1; await chrome.storage.local.set({ settings }) })
        await expect(card(page)).toHaveCount(0)
    })

    test('trusted Quick rejects invalid ranges/non-Translate before HTTP and Options cannot claim a Quick handoff', async ({ configureProvider, openFixturePage, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-context', language: 'en' })
        const page = await openFixturePage('quick-contextual'), storage = await inspector(context, extensionId), world = await quickLookupWorld(page, extensionId)
        try {
            for (const payload of [
                { actionId: 'polish', contextualLookup: { start: 4, end: 8 } },
                { actionId: 'translate', contextualLookup: { start: 3, end: 8 } },
                { actionId: 'translate', contextualLookup: { start: 0, end: QUICK_CONTEXT_SOURCE.length } },
                { actionId: 'translate', contextualLookup: { start: 4, end: 40_001 } },
            ]) {
                const data = { text: QUICK_CONTEXT_SOURCE, sourceLanguage: 'en', targetLanguage: 'ja', surface: 'workbench', ...payload }
                const reply = await world.evaluate(`(async () => { const port = chrome.runtime.connect({name:'translation.v1'}); try { return await new Promise((resolve,reject) => { const timer=setTimeout(() => reject(new Error('No terminal')),5000); port.onMessage.addListener(message => {clearTimeout(timer);resolve(message)}); port.postMessage({version:1,type:'translation.start',requestId:'bad-context',payload:${JSON.stringify(data)}}) }) } finally {port.disconnect()} })()`)
                expect(reply).toMatchObject({ type: 'translation.failed', payload: { error: { reason: 'request-invalid' } } })
            }
            const reply: unknown = await storage.evaluate(async (text): Promise<unknown> => chrome.runtime.sendMessage({ version: 1, type: 'workbench.handoff', windowId: 1, surface: 'quick', payload: { text, sourceLanguage: 'en', targetLanguage: 'ja', actionId: 'translate', contextualLookup: { start: 4, end: 8 }, result: '', outputRenderingFormat: 'inherit', status: 'idle' } }), QUICK_CONTEXT_SOURCE)
            expect(reply).toBeUndefined()
            const values = await data(storage); expect(values.history).toHaveLength(0); expect(values.vocabulary).toHaveLength(0)
            // The refusals are noted for the "About" page, without the text they were about.
            expect(Object.keys(values.session)).toEqual(['diagnostics']); expect(JSON.stringify(values.session)).not.toContain(QUICK_CONTEXT_SOURCE)
            expect(server.requests).toHaveLength(0)
        } finally { await world.dispose() }
    })

    test('current context handoff, History, a fresh Worker and current JSON restore without a Provider replay', async ({ configureProvider, openFixturePage, context, extensionId, serviceWorker, server }, testInfo) => {
        await configureProvider({ apiKey: 'sk-context', language: 'en', quickCard: { startPinned: true } })
        // This test drives a workspace tab. Keep the native open real without creating a competing workspace receiver.
        await serviceWorker.evaluate(() => chrome.sidePanel.setOptions({ path: 'options.html' }))
        const page = await openFixturePage('quick-contextual'), storage = await inspector(context, extensionId), panel = await context.newPage()
        await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`); await panel.locator('#workbench-input').fill('Keep this existing draft')
        await chooseQuickSource(page, '#source'); await completed(page); await lookup(page)
        await keepPanelInTab(context)
        await button(page, 'Open in side panel').click(); await expect(card(page)).toHaveCount(0)
        await expect(panel.locator('#workbench-input')).toHaveValue(QUICK_CONTEXT_SOURCE)
        await panel.getByRole('button', { name: 'Back', exact: true }).click()
        await expect(panel.locator('#workbench-input')).toHaveValue('Keep this existing draft')
        await chooseQuickSource(page, '#source'); await completed(page); await lookup(page, secondStart, secondStart + 4)
        const before = await data(storage), last = before.history.find(item => item.contextualLookup?.start === secondStart)!
        await button(page, 'Open in side panel').click(); await expect(card(page)).toHaveCount(0)
        await expect(panel.locator('#workbench-input')).toHaveValue(QUICK_CONTEXT_SOURCE)
        await expect(panel.locator('.lookup-current')).toContainText('bank')
        await expect(panel.locator('.translation-result')).toContainText('The edge of a river.')
        const targets = await context.newCDPSession(panel)
        try {
            const { targetInfos } = await targets.send('Target.getTargets')
            expect(targetInfos.filter(target => target.url === panel.url())).toHaveLength(1)
        } finally { await targets.detach() }
        expect(server.requests).toHaveLength(3)
        await expect.poll(() => panel.evaluate(async () => {
            const window = await chrome.windows.getCurrent()
            const session = (await chrome.storage.session.get(`workbench.window.${window.id}`))[`workbench.window.${window.id}`] as { draft?: { contextualLookup?: { start: number; end: number }; result?: string } }
            return session.draft
        })).toMatchObject({ contextualLookup: { start: secondStart, end: secondStart + 4 }, result: last.result })
        await panel.close(); await stopExtensionWorker(context, serviceWorker, storage)
        const restored = await context.newPage(); await restored.goto(`chrome-extension://${extensionId}/sidepanel.html`)
        await expect(restored.locator('#workbench-input')).toHaveValue(QUICK_CONTEXT_SOURCE)
        await expect(restored.locator('.lookup-current')).toContainText('bank')
        await restored.getByRole('button', { name: 'History', exact: true }).click()
        await restoreSavedRecord(restored.locator(`[data-history-id="${last.id}"]`))
        await expect(restored.locator('.record-restore')).toHaveCount(0)
        await expect(restored.locator('.lookup-current')).toContainText('bank')
        await openGeneralGroup(storage, 'data')
        await expect(storage.locator('[data-backup-segment="export"]')).toBeVisible()
        const [download] = await Promise.all([storage.waitForEvent('download'), storage.getByRole('button', { name: 'Export backup', exact: true }).click()])
        const path = testInfo.outputPath('current-quick-context.json'); await download.saveAs(path)
        const file = JSON.parse(readFileSync(path, 'utf8')) as { history: HistoryItemV1[]; vocabulary: VocabularyItemV1[]; settings: Settings }
        const byId = <T extends { id: string }>(items: T[]) => [...items].sort((a, b) => a.id.localeCompare(b.id))
        expect(byId(file.history)).toEqual(byId(before.history)); expect(byId(file.vocabulary)).toEqual(byId(before.vocabulary))
        expect(file.history.filter(item => item.contextualLookup)).toHaveLength(2)
        await chooseBackupFile(storage.locator('input[type=file]'), path)
        const summary = storage.locator('[data-backup-summary]'); await expect(summary).toBeVisible()
        await summary.getByRole('button', { name: 'Import', exact: true }).click(); await summary.getByRole('button', { name: 'Import now', exact: true }).click()
        await expect(storage.locator('[data-backup-results]')).toBeVisible()
        const after = await data(storage); expect(byId(after.history)).toEqual(byId(before.history)); expect(byId(after.vocabulary)).toEqual(byId(before.vocabulary))
        expect(server.requests).toHaveLength(3)
    })

    test('native keyboard ranges keep Unicode UTF-16 positions after a real LF source and never split the emoji', async ({ configureProvider, openFixturePage, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-context', language: 'en', quickCard: { startPinned: true } })
        const page = await openFixturePage('quick-contextual'), storage = await inspector(context, extensionId)
        const text = '😀 e\u0301 prefix\nThe bank is open.'
        await page.locator('#field').fill(text); await chooseQuickControlSource(page, '#field', 0, text.length); await completed(page)
        await quickOriginal(page).focus(); await page.keyboard.press('Control+Home')
        await page.keyboard.press('Shift+ArrowRight')
        expect(await quickOriginal(page).evaluate(element => { const field = element as HTMLTextAreaElement; return { start: field.selectionStart, end: field.selectionEnd } })).toEqual({ start: 0, end: 2 })
        await expect(quickLookupButton(page)).toBeDisabled()
        await page.keyboard.press('Control+Home')
        const start = text.indexOf('bank'), graphemes = [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text.slice(0, start))].length
        for (let index = 0; index < graphemes; index++) await page.keyboard.press('ArrowRight')
        for (let index = 0; index < 4; index++) await page.keyboard.press('Shift+ArrowRight')
        await expect(quickLookupButton(page)).toBeEnabled(); await clickQuickBranch(page, quickLookupButton(page)); await completed(page)
        request(server, start, start + 4, text)
        expect((await data(storage)).history.find(item => item.contextualLookup)?.contextualLookup).toEqual({ start, end: start + 4 })
    })

    test('explicit context autoCollect overrides dictionaryMode off and cached views never add review counts', async ({ configureProvider, openFixturePage, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-context', language: 'en', quickCard: { startPinned: true } })
        const storage = await inspector(context, extensionId)
        await storage.evaluate(async () => { const { settings }: { settings: Settings } = await chrome.storage.local.get('settings'); settings.vocabulary = { dictionaryMode: false, autoCollect: true, highlight: false }; settings.revision += 1; await chrome.storage.local.set({ settings }) })
        const page = await openFixturePage('quick-contextual')
        await chooseQuickSource(page, '#source'); await completed(page); await lookup(page)
        expect((await data(storage)).vocabulary).toMatchObject([{ term: 'bank', reviewCount: 0 }])
        await retryTranslation(card(page))
        await expect.poll(() => server.requests.length).toBe(3)
        await completed(page)
        await expect.poll(async () => (await data(storage)).vocabulary[0]?.reviewCount).toBe(1)
        const before = await data(storage)
        await navigation(page, -1).click(); await navigation(page, 1).click(); expect(await data(storage)).toEqual(before)
        expect(server.requests).toHaveLength(3)
    })
})

test('keyboard follows the active end through soft wraps and hard breaks inside the original only', async ({ configureProvider, openFixturePage, server }, info) => {
    await configureProvider({ apiKey: 'sk-generation', language: 'en', theme: 'dark', fontSize: 'large' })
    const page = await openFixturePage('quick-contextual')
    await resizeViewport(page, { width: 800, height: 720 })
    const text = 'Start ' + 'one two three four five six seven eight '.repeat(15) + 'bank\n' + 'last line\n'.repeat(20) + 'Finish'
    await page.locator('#field').fill(text)
    await chooseQuickControlSource(page, '#field', 0, text.length)
    await completed(page)
    const field = quickOriginal(page), reading = card(page).locator('.ai-card__reading')
    await field.focus()
    await reading.evaluate(node => { node.scrollTop = 30 })
    const outside = () => reading.evaluate(node => [scrollY, node.scrollTop])
    const before = await outside()
    const state = () => field.evaluate(node => {
        const area = node as HTMLTextAreaElement
        return { top: area.scrollTop, remaining: area.scrollHeight - area.clientHeight - area.scrollTop,
            term: area.value.slice(area.selectionStart, area.selectionEnd), direction: area.selectionDirection }
    })
    await field.evaluate(node => { node.scrollTop = node.scrollHeight })
    expect((await state()).top).toBeGreaterThan(200)
    await page.keyboard.press('Control+Home')
    for (let i = 0; i < 5; i++) await page.keyboard.press('Shift+ArrowRight')
    expect(await state()).toMatchObject({ top: 0, term: 'Start', direction: 'forward' })
    await expect(card(page).locator('.selection-preview').filter({ visible: true })).toHaveText('Start')
    await page.screenshot({ path: info.outputPath('keyboard-first.png') })
    await page.keyboard.press('End')
    for (let i = 0; i < 4; i++) await page.keyboard.press('Shift+ArrowLeft')
    const middle = await state()
    expect(middle).toMatchObject({ term: 'bank', direction: 'backward' })
    expect(middle.top).toBeGreaterThan(100)
    expect(middle.remaining).toBeGreaterThan(100)
    await page.screenshot({ path: info.outputPath('keyboard-wrap.png') })
    // Cross the newline after the soft wraps. Hit-test the new visible row independently of font widths.
    await page.keyboard.press('End')
    await page.keyboard.press('ArrowRight')
    for (let i = 0; i < 4; i++) await page.keyboard.press('Shift+ArrowRight')
    expect((await state()).term).toBe('last')
    const box = (await field.boundingBox())!
    await page.mouse.dblclick(box.x + 25, box.y + box.height - 14)
    expect((await state()).term).toBe('last')
    await page.keyboard.press('Control+Home')
    await page.keyboard.press('End')
    await page.keyboard.press('Control+Shift+End')
    expect((await state()).remaining).toBeLessThanOrEqual(1)
    expect(await state()).toMatchObject({ direction: 'forward', term: text.slice(text.indexOf('\n')) })
    await page.keyboard.press('Control+Shift+Home')
    expect(await state()).toMatchObject({ top: 0, direction: 'backward', term: text.split('\n')[0] })
    await expect(field).toBeFocused()
    expect(await outside()).toEqual(before)
    expect(server.requests).toHaveLength(1)
})
