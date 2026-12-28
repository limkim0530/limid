import { chooseBackupFile, choosePageSelect } from '../fixtures/page-controls'
import { chooseSettingsRadio, chooseGeneralGroup, openGeneralGroup  } from '../fixtures/options-navigation'
import { setAccentColor } from '../fixtures/theme-color'
import { restoreSavedRecord, showRecordDetails } from '../fixtures/panel-records'
import type { HistoryItemV1, Locale, Settings, VocabularyItemV1, WorkbenchSession } from '@limid/contracts'
import type { BrowserContext, Page } from '@playwright/test'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { optionsMessages } from '../../src/i18n/messages/options'
import { sidepanelMessages } from '../../src/i18n/messages/sidepanel'
import { card, expect, keepPanelInTab, resizeViewport, selectControlText, selectElementText, stopExtensionWorker, test, trigger, retryTranslation, tabToControl } from '../fixtures/extension'
import { CONTEXTUAL_SOURCE, contextualFixtureResult, type FixtureServer } from '../fixtures/fixture-server'

const output = resolve('.output/e2e/contextual-lookup')
mkdirSync(output, { recursive: true })
const source = (page: Page) => page.locator('#workbench-input')
const lookup = (page: Page) => page.locator('.lookup-submit')
const current = (page: Page) => page.locator('.lookup-current')
const strings = (value: unknown): string[] => typeof value === 'string' ? [value] : value && typeof value === 'object' ? Object.values(value).flatMap(strings) : []

async function workspace(context: BrowserContext, extensionId: string) {
    const page = await context.newPage()
    await page.goto(`chrome-extension://${extensionId}/sidepanel.html`)
    await expect(source(page)).toBeVisible()
    return page
}
async function general(context: BrowserContext, extensionId: string, _locale: Locale = 'en') {
    const page = await context.newPage()
    await page.goto(`chrome-extension://${extensionId}/options.html`)
    await openGeneralGroup(page, 'appearance')
    return page
}
async function ordinary(page: Page, text = CONTEXTUAL_SOURCE, locale: Locale = 'en') {
    await source(page).fill(text)
    await page.getByRole('button', { name: sidepanelMessages[locale]['run.translate'], exact: true }).click()
    await expect(page.locator('main')).toHaveAttribute('data-status', 'completed')
}
/** Actual keyboard selection for the ASCII occurrences used here; no range or React state is written. */
async function selectKeyboard(page: Page, start: number, end: number) {
    await page.bringToFront(); await source(page).scrollIntoViewIfNeeded(); await source(page).focus()
    await page.keyboard.press('Control+Home')
    for (let index = 0; index < start; index++) await page.keyboard.press('ArrowRight')
    for (let index = start; index < end; index++) await page.keyboard.press('Shift+ArrowRight')
    await expect(lookup(page)).toBeEnabled()
}
async function runLookup(page: Page, start = 4, end = 8) {
    await selectKeyboard(page, start, end); await lookup(page).click()
    await expect(page.locator('main')).toHaveAttribute('data-status', 'completed')
}
function checkRequest(server: FixtureServer, expected: string, start: number, end: number) {
    const fields = strings(server.requests.at(-1)?.body)
    const user = fields.filter((field) => field.startsWith('{"contextBefore":'))
    expect(user).toHaveLength(1)
    const decoded = JSON.parse(user[0]!) as { contextBefore: string; selectedWord: string; contextAfter: string; selectionStart: number; selectionEnd: number }
    expect(Object.keys(decoded)).toEqual(['contextBefore', 'selectedWord', 'contextAfter', 'selectionStart', 'selectionEnd'])
    expect(decoded).toEqual({ contextBefore: expected.slice(0, start), selectedWord: expected.slice(start, end), contextAfter: expected.slice(end), selectionStart: start, selectionEnd: end })
    expect(decoded.contextBefore + decoded.selectedWord + decoded.contextAfter).toBe(expected)
    expect(fields.filter((field) => field.includes('You help a learner of '))).toHaveLength(1)
    return decoded
}
async function stores(page: Page) {
    return page.evaluate(async () => {
        const open = indexedDB.open('limid', 3)
        open.onupgradeneeded = () => open.transaction?.abort()
        const db = await new Promise<IDBDatabase>((resolve, reject) => { open.onsuccess = () => resolve(open.result); open.onerror = () => reject(open.error ?? new Error('Open failed')) })
        try {
            const transaction = db.transaction(['history', 'vocabulary'], 'readonly')
            const done = new Promise<void>((resolve, reject) => { transaction.oncomplete = () => resolve(); transaction.onabort = () => reject(transaction.error ?? new Error('Aborted')) })
            const read = <T,>(store: string) => new Promise<T[]>((resolve, reject) => { const request = transaction.objectStore(store).getAll(); request.onsuccess = () => resolve(request.result as T[]); request.onerror = () => reject(request.error ?? new Error('Read failed')) })
            const [history, vocabulary] = await Promise.all([read<HistoryItemV1 & { favoriteKey: number }>('history'), read<VocabularyItemV1>('vocabulary')])
            await done
            const local = await chrome.storage.local.get('settings')
            return { history, vocabulary, settings: local.settings as Settings }
        } finally { db.close() }
    })
}
async function session(page: Page): Promise<WorkbenchSession | undefined> {
    return page.evaluate(async () => { const window = await chrome.windows.getCurrent(); return (await chrome.storage.session.get(`workbench.window.${window.id}`))[`workbench.window.${window.id}`] as WorkbenchSession | undefined })
}

test.describe('explicit context lookup', () => {
    for (const variant of [
        { locale: 'en', theme: 'light', width: 1024, fontSize: 'default', density: 'comfortable', accent: null },
        { locale: 'en', theme: 'dark', width: 320, fontSize: 'large', density: 'compact', accent: '#ffffff' },
        { locale: 'zh-CN', theme: 'light', width: 320, fontSize: 'large', density: 'compact', accent: '#ffff00' },
        { locale: 'zh-CN', theme: 'dark', width: 1024, fontSize: 'large', density: 'comfortable', accent: '#aa00ff' },
    ] as const) {
        test(`keeps controls, marks and focus visible for ${variant.locale}/${variant.theme}/${variant.width}`, async ({ configureProvider, context, extensionId, server }) => {
            await configureProvider({ apiKey: 'sk-context', language: variant.locale, theme: variant.theme })
            const options = await general(context, extensionId, variant.locale)
            const catalog = optionsMessages[variant.locale]
            await choosePageSelect(options.getByRole('combobox', { name: catalog['appearance.fontSize'], exact: true }), variant.fontSize)
            await chooseSettingsRadio(options, catalog['appearance.density'], variant.density)
            if (variant.accent) await setAccentColor(options, variant.accent)
            const saving = options.getByRole('button', { name: catalog['save.button'], exact: true })
            if (await saving.isEnabled()) { await saving.click(); await expect(saving).toBeDisabled() }
            const panel = await workspace(context, extensionId)
            await resizeViewport(panel, { width: variant.width, height: 800 })
            await ordinary(panel, CONTEXTUAL_SOURCE, variant.locale)
            await expect(panel.locator('.translation-result .ai-markdown')).toBeVisible()
            const parent = await panel.locator('.translation-result').textContent()
            await selectKeyboard(panel, 4, 8); await tabToControl(panel, lookup(panel)); await expect(lookup(panel)).toBeFocused()
            expect(await lookup(panel).evaluate((node) => Number.parseFloat(getComputedStyle(node).outlineWidth))).toBe(2)
            await lookup(panel).click(); await expect(panel.locator('main')).toHaveAttribute('data-status', 'completed')
            await expect(current(panel)).toContainText('bank')
            await expect(panel.locator('.comparison-original')).toHaveCount(0)
            const metrics = await panel.evaluate(() => ({
                width: innerWidth, scrollWidth: document.documentElement.scrollWidth,
                markFont: Number.parseFloat(getComputedStyle(document.querySelector('.lookup-current')!).fontSize),
                heights: [...document.querySelectorAll('.contextual-lookup button')]
                    .filter(node => node.getClientRects().length > 0)
                    .map(node => node.getBoundingClientRect().height),
            }))
            expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.width + 1)
            expect(metrics.markFont).toBe(variant.fontSize === 'large' ? 16.25 : 13)
            expect(metrics.heights.length).toBeGreaterThanOrEqual(2)
            expect(Math.min(...metrics.heights)).toBeGreaterThanOrEqual(28)
            await panel.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' })
            expect(await current(panel).evaluate((node) => getComputedStyle(node).forcedColorAdjust)).toBe('auto')
            await resizeViewport(panel, { width: 320, height: 320 })
            await panel.getByRole('button', { name: sidepanelMessages[variant.locale]['lookup.exit'], exact: true }).scrollIntoViewIfNeeded()
            expect(await panel.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
            await panel.getByRole('button', { name: sidepanelMessages[variant.locale]['lookup.back'], exact: true }).click()
            await expect(panel.locator('.translation-result .ai-markdown')).toBeVisible()
            await expect(panel.locator('.translation-result')).toHaveText(parent ?? '')
            expect(server.requests).toHaveLength(2)
            writeFileSync(resolve(output, `visual-${variant.locale}-${variant.theme}.json`), JSON.stringify({ variant, metrics, requests: server.requests }, null, 2))
        })
    }
    test('collects only the selected word, reviews it once on completion and honors current auto-collection settings', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-context' })
        const panel = await workspace(context, extensionId)
        await source(panel).fill(CONTEXTUAL_SOURCE); await runLookup(panel)
        expect((await stores(panel)).vocabulary).toHaveLength(0)
        await panel.locator('.result-actions').getByRole('button', { name: 'Save word', exact: true }).click()
        await expect(panel.locator('.result-actions').getByRole('button', { name: 'Saved', exact: true })).toBeVisible()
        expect((await stores(panel)).vocabulary[0]).toMatchObject({ term: 'bank', reviewCount: 0 })
        await retryTranslation(panel); await expect(panel.locator('main')).toHaveAttribute('data-status', 'completed')
        expect((await stores(panel)).vocabulary[0]?.reviewCount).toBe(1)
        const options = await general(context, extensionId)
        await chooseGeneralGroup(options, 'learning')
        await options.getByRole('checkbox', { name: optionsMessages.en['vocabulary.dictionaryMode'], exact: true }).uncheck()
        await options.getByRole('checkbox', { name: optionsMessages.en['vocabulary.autoCollect'], exact: true }).check()
        await options.getByRole('button', { name: optionsMessages.en['save.button'], exact: true }).click()
        await expect(options.getByRole('button', { name: optionsMessages.en['save.button'], exact: true })).toBeDisabled()
        const index = CONTEXTUAL_SOURCE.indexOf('money')
        await runLookup(panel, index, index + 5)
        const saved = await stores(panel)
        expect(saved.vocabulary.find((item) => item.term === 'money')).toMatchObject({ reviewCount: 0 })
        expect(saved.vocabulary.find((item) => item.term === 'bank')?.reviewCount).toBe(1)
        await panel.getByRole('button', { name: 'Return to previous task', exact: true }).click()
        expect((await stores(panel)).vocabulary.find((item) => item.term === 'bank')?.reviewCount).toBe(1)
        expect(server.requests).toHaveLength(3)
    })

    for (const layout of ['standard', 'compact'] as const) {
        test(`receives ${layout} Quick text and requires a second explicit workbench lookup`, async ({ configureProvider, context, extensionId, server, openFixturePage }) => {
            await configureProvider({ apiKey: 'sk-context', quickCard: { layout } })
            const web = await openFixturePage()
            await selectElementText(web, '#para'); await trigger(web).click()
            await expect(card(web)).toHaveAttribute('data-status', 'completed')
            if (layout === 'compact') await card(web).getByRole('button', { name: 'Show the full card', exact: true }).click()
            await keepPanelInTab(context)
            await card(web).getByRole('button', { name: 'Open in side panel', exact: true }).click()
            // A click returns at the first await; close acknowledges the actual pending write before Panel bootstrap.
            await expect(card(web)).toHaveCount(0)
            const panel = await workspace(context, extensionId)
            const original = await web.locator('#para').textContent() ?? ''
            await expect(source(panel)).toHaveValue(original)
            await expect(current(panel)).toHaveCount(0)
            expect(server.requests).toHaveLength(1)
            const word = original.indexOf('fox')
            await runLookup(panel, word, word + 3)
            checkRequest(server, original, word, word + 3)
            await panel.getByRole('button', { name: 'Return to previous task', exact: true }).click()
            await expect(current(panel)).toHaveCount(0)
            expect(server.requests).toHaveLength(2)
        })
    }

    test('round-trips current JSON ranges, rejects bad ranges before summary and reopens History without replay', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-context' })
        const panel = await workspace(context, extensionId)
        await ordinary(panel); await runLookup(panel)
        const index = CONTEXTUAL_SOURCE.lastIndexOf('bank')
        await runLookup(panel, index, index + 4)
        await panel.getByRole('button', { name: 'History', exact: true }).click()
        await panel.getByRole('button', { name: /^Star Lookup:/ }).first().click()
        const options = await general(context, extensionId)
        await chooseGeneralGroup(options, 'data')
        const [download] = await Promise.all([options.waitForEvent('download'), options.getByRole('button', { name: 'Export backup', exact: true }).click()])
        const path = resolve(output, 'context-history-roundtrip.json')
        await download.saveAs(path)
        const file = JSON.parse(readFileSync(path, 'utf8')) as { history: HistoryItemV1[]; settings: Settings; vocabulary: VocabularyItemV1[] }
        expect(file.history).toHaveLength(3)
        expect(file.history.filter((item) => item.contextualLookup)).toHaveLength(2)
        expect(file.history.some((item) => item.contextualLookup && item.favorite)).toBe(true)
        const before = await stores(options), invalid = structuredClone(file)
        invalid.history.find((item) => item.contextualLookup)!.contextualLookup = { start: 4, end: 40_001 }
        await chooseBackupFile(options.locator('input[type="file"]'), { name: 'bad-current-range.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(invalid)) })
        await expect(options.locator('[data-backup-summary]')).toHaveCount(0)
        await expect(options.locator('input[type="file"]')).toBeEnabled()
        expect(await stores(options)).toEqual(before)
        await chooseBackupFile(options.locator('input[type="file"]'), path)
        const summary = options.locator('[data-backup-summary]')
        await expect(summary).toBeVisible(); await summary.getByRole('button', { name: 'Import', exact: true }).click(); await summary.getByRole('button', { name: 'Import now', exact: true }).click()
        await expect(options.locator('[data-backup-results]')).toBeVisible()
        const after = await stores(options)
        expect(after.history).toEqual(before.history)
        expect(after.vocabulary).toEqual(before.vocabulary)
        await panel.getByRole('button', { name: 'Translate workspace', exact: true }).click(); await panel.getByRole('button', { name: 'History', exact: true }).click()
        const item = file.history.find((item) => item.contextualLookup)!
        await restoreSavedRecord(panel.locator(`[data-history-id="${item.id}"]`))
        await expect.poll(async () => (await session(panel))?.draft?.contextualLookup).toEqual(item.contextualLookup)
        expect(server.requests).toHaveLength(3)
        writeFileSync(resolve(output, 'json-roundtrip-evidence.json'), JSON.stringify({ file, before, after, requests: server.requests }, null, 2))
    })

    test('refuses an Options context port even when its payload claims to be a workbench', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-context' })
        const page = await general(context, extensionId)
        await page.evaluate(async () => { await chrome.runtime.sendMessage({ version: 1, type: 'history.stats' }) })
        const before = await stores(page)
        const reply: unknown = await page.evaluate(async (text) => {
            const port = chrome.runtime.connect({ name: 'translation.v1' })
            try {
                return await new Promise<unknown>((resolve, reject) => {
                    const timer = setTimeout(() => reject(new Error('No reply')), 5000)
                    port.onMessage.addListener((message: unknown) => { clearTimeout(timer); resolve(message) })
                    port.postMessage({ version: 1, type: 'translation.start', requestId: 'forged-options', payload: { text, sourceLanguage: 'en', targetLanguage: 'zh-Hans', actionId: 'translate', contextualLookup: { start: 4, end: 8 }, surface: 'workbench' } })
                })
            } finally { port.disconnect() }
        }, CONTEXTUAL_SOURCE)
        expect(reply).toMatchObject({ type: 'translation.failed', payload: { error: { code: 'CONFIG_INVALID', reason: 'request-invalid' } } })
        expect(await stores(page)).toEqual(before)
        expect(server.requests).toHaveLength(0)
    })
    test('rejects full selection, blank, punctuation, line breaks and overlong terms without requests', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-context' })
        const panel = await workspace(context, extensionId)
        for (const [text, start, end] of [
            [CONTEXTUAL_SOURCE, 0, CONTEXTUAL_SOURCE.length], ['A !!! B', 2, 5], ['A   B', 1, 4], ['A b\nc D', 2, 5], [`A ${'b'.repeat(101)} Z`, 2, 103], ['  bank  ', 2, 6],
        ] as const) {
            await source(panel).fill(text)
            await selectControlText(panel, '#workbench-input', start, end)
            await expect(lookup(panel)).toBeDisabled()
        }
        await source(panel).fill(CONTEXTUAL_SOURCE); await source(panel).focus(); await panel.keyboard.press('Control+A')
        await expect(lookup(panel)).toBeDisabled()
        expect(server.requests).toHaveLength(0)
    })

    test('composition events reject lookup and Ctrl+Enter uses the current ordinary form, not a candidate', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-context' })
        const panel = await workspace(context, extensionId)
        await source(panel).fill(CONTEXTUAL_SOURCE); await selectKeyboard(panel, 4, 8)
        // Controlled browser events exercise the actual App; they do not claim a Windows IME session.
        await source(panel).evaluate((node) => {
            node.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
            node.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, isComposing: true, bubbles: true }))
        })
        await expect(lookup(panel)).toBeDisabled(); expect(server.requests).toHaveLength(0)
        await source(panel).evaluate((node) => node.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })))
        await selectKeyboard(panel, 4, 8); await panel.keyboard.press('Control+Enter')
        await expect(panel.locator('main')).toHaveAttribute('data-status', 'completed')
        expect(strings(server.requests[0]?.body).some((field) => field.startsWith('{"contextBefore":'))).toBe(false)
        await expect(current(panel)).toHaveCount(0)
        expect(server.requests).toHaveLength(1)
    })

    test('Stop preserves a context fragment, Retry is explicit, and Back cancels with no extra history', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-context' })
        const panel = await workspace(context, extensionId)
        await ordinary(panel)
        server.holdNextStream()
        await selectKeyboard(panel, 4, 8); await lookup(panel).click()
        await expect(panel.locator('.translation-result')).toContainText('bank')
        await panel.locator('.result-toolbar').getByRole('button', { name: 'Stop', exact: true }).click()
        await expect(panel.locator('main')).toHaveAttribute('data-status', 'cancelled')
        await expect.poll(() => server.requests[1]?.aborted).toBe(true)
        expect((await stores(panel)).history).toHaveLength(1)
        await retryTranslation(panel)
        await expect(panel.locator('main')).toHaveAttribute('data-status', 'completed', { timeout: 15000 })
        expect((await stores(panel)).history).toHaveLength(2)
        server.holdNextStream()
        await selectKeyboard(panel, CONTEXTUAL_SOURCE.lastIndexOf('bank'), CONTEXTUAL_SOURCE.lastIndexOf('bank') + 4); await lookup(panel).click()
        await expect(panel.locator('.translation-result')).toContainText('bank')
        await panel.getByRole('button', { name: 'Return to previous task', exact: true }).click()
        await expect.poll(() => server.requests[3]?.aborted).toBe(true)
        await panel.getByRole('button', { name: 'Forward', exact: true }).click()
        await expect(panel.locator('main')).toHaveAttribute('data-status', 'cancelled')
        expect(server.requests).toHaveLength(4)
        expect((await stores(panel)).history).toHaveLength(2)
    })

    test('restores the current context after Worker Stop and panel reopen without replay and Exit saves no range', async ({ configureProvider, context, extensionId, serviceWorker, server }) => {
        await configureProvider({ apiKey: 'sk-context' })
        const panel = await workspace(context, extensionId)
        await source(panel).fill(CONTEXTUAL_SOURCE); await runLookup(panel)
        await expect.poll(async () => (await session(panel))?.draft?.contextualLookup).toEqual({ start: 4, end: 8 })
        await stopExtensionWorker(context, serviceWorker, panel)
        await expect(current(panel)).toContainText('bank')
        await panel.close()
        const restored = await workspace(context, extensionId)
        await expect(current(restored)).toContainText('bank')
        await expect(restored.locator('.lookup-reading')).toHaveCount(0)
        await expect(restored.getByRole('button', { name: 'Return to previous task', exact: true })).toBeDisabled()
        expect(server.requests).toHaveLength(1)
        await retryTranslation(restored); await expect(restored.locator('main')).toHaveAttribute('data-status', 'completed')
        expect(server.requests).toHaveLength(2)
        checkRequest(server, CONTEXTUAL_SOURCE, 4, 8)
        await restored.getByRole('button', { name: 'Exit context lookup', exact: true }).click()
        await expect.poll(async () => (await session(restored))?.draft?.contextualLookup).toBeUndefined()
        await expect(source(restored)).toHaveValue(CONTEXTUAL_SOURCE)
        await expect(source(restored)).toBeFocused()
    })
    for (const protocol of ['openai-chat', 'openai-responses', 'anthropic-messages', 'gemini-generate-content'] as const) {
        test(`uses one complete JSON occurrence through ${protocol}`, async ({ configureProvider, context, extensionId, server }) => {
            await configureProvider({ apiKey: 'sk-ok', protocol })
            const panel = await workspace(context, extensionId)
            await source(panel).fill(CONTEXTUAL_SOURCE)
            await selectKeyboard(panel, 4, 8)
            expect(server.requests).toHaveLength(0)
            await lookup(panel).click(); await expect(panel.locator('main')).toHaveAttribute('data-status', 'completed')
            expect(server.requests).toHaveLength(1)
            checkRequest(server, CONTEXTUAL_SOURCE, 4, 8)
            await expect(source(panel)).toHaveValue(CONTEXTUAL_SOURCE)
            await expect(current(panel)).toContainText('bank')
            expect((await stores(panel)).history[0]?.contextualLookup).toEqual({ start: 4, end: 8 })
            writeFileSync(resolve(output, `protocol-${protocol}.json`), JSON.stringify({ protocol, requests: server.requests, data: await stores(panel) }, null, 2))
        })
    }

    test('keeps ordinary and two positions separate, retries in place and returns with safe original markup', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-context' })
        const panel = await workspace(context, extensionId)
        await ordinary(panel)
        await expect.poll(async () => (await session(panel))?.draft).toMatchObject({ outputRenderingFormat: 'inherit' as const, text: CONTEXTUAL_SOURCE, status: 'completed' })
        const parent = (await session(panel))!.draft!.result
        await runLookup(panel)
        checkRequest(server, CONTEXTUAL_SOURCE, 4, 8)
        const first = contextualFixtureResult('bank')
        await expect.poll(async () => (await session(panel))?.draft).toMatchObject({ outputRenderingFormat: 'inherit' as const, text: CONTEXTUAL_SOURCE, contextualLookup: { start: 4, end: 8 }, result: first, status: 'completed' })
        await expect(source(panel)).toHaveValue(CONTEXTUAL_SOURCE)
        await expect(panel.locator('.comparison-original')).toHaveCount(0)
        await retryTranslation(panel)
        await expect.poll(() => server.requests[2]?.completed).toBe(true)
        await expect(panel.locator('main')).toHaveAttribute('data-status', 'completed')
        const secondStart = CONTEXTUAL_SOURCE.lastIndexOf('bank')
        await runLookup(panel, secondStart, secondStart + 4)
        checkRequest(server, CONTEXTUAL_SOURCE, secondStart, secondStart + 4)
        await expect.poll(async () => (await session(panel))?.draft).toMatchObject({ outputRenderingFormat: 'inherit' as const, contextualLookup: { start: secondStart, end: secondStart + 4 }, result: contextualFixtureResult('bank', true), status: 'completed' })
        await expect(panel.locator('.translation-result')).toContainText('The edge of a river.')
        await panel.getByRole('button', { name: 'Return to previous task', exact: true }).click()
        await expect.poll(async () => (await session(panel))?.draft).toMatchObject({ outputRenderingFormat: 'inherit' as const, text: CONTEXTUAL_SOURCE, contextualLookup: { start: 4, end: 8 }, result: first, status: 'completed' })
        await expect(current(panel)).toContainText('bank')
        await expect(panel.locator('.translation-result')).toContainText('A financial institution.')
        await panel.getByRole('button', { name: 'Return to previous task', exact: true }).click()
        await expect.poll(async () => (await session(panel))?.draft).toMatchObject({ outputRenderingFormat: 'inherit' as const, text: CONTEXTUAL_SOURCE, result: parent, status: 'completed' })
        await expect.poll(async () => (await session(panel))?.draft?.contextualLookup).toBeUndefined()
        await expect(current(panel)).toHaveCount(0)
        await expect(panel.locator('.translation-result')).toContainText('Ordinary parent result.')
        await panel.getByRole('button', { name: 'Forward', exact: true }).click()
        await expect.poll(async () => (await session(panel))?.draft).toMatchObject({ outputRenderingFormat: 'inherit' as const, contextualLookup: { start: 4, end: 8 }, result: first, status: 'completed' })
        expect(server.requests).toHaveLength(4)
        const data = await stores(panel)
        expect(data.history).toHaveLength(3)
        for (const row of data.history) {
            const fields: unknown[] = ['limid.history-key', 2, row.actionId, row.sourceLanguage, row.targetLanguage, row.text]
            if (row.contextualLookup) fields.push(['contextual-lookup', row.contextualLookup.start, row.contextualLookup.end])
            expect(row.dedupeKey).toBe(createHash('sha256').update(JSON.stringify(fields)).digest('hex'))
        }
        await panel.getByRole('button', { name: 'History', exact: true }).click()
        await expect(panel.locator('.history-item')).toHaveCount(3)
        for (const row of data.history) {
            const details = await showRecordDetails(panel.locator('[data-history-id="' + row.id + '"]'))
            await expect(details.locator('.history-context-lookup')).toHaveCount(row.contextualLookup ? 1 : 0)
        }
    })

    test('uses Shift selection then Tab and Enter as the explicit action', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-context' })
        const panel = await workspace(context, extensionId)
        await source(panel).fill(CONTEXTUAL_SOURCE); await selectKeyboard(panel, 4, 8)
        await tabToControl(panel, lookup(panel)); await expect(lookup(panel)).toBeFocused()
        expect(server.requests).toHaveLength(0)
        await panel.keyboard.press('Enter'); await expect(panel.locator('main')).toHaveAttribute('data-status', 'completed')
        checkRequest(server, CONTEXTUAL_SOURCE, 4, 8)
        expect(server.requests).toHaveLength(1)
    })

    test('creates a candidate from a real mouse double click without requesting until click', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-context' })
        const panel = await workspace(context, extensionId)
        await source(panel).fill(CONTEXTUAL_SOURCE); await panel.bringToFront(); await source(panel).scrollIntoViewIfNeeded()
        const point = await source(panel).evaluate((node) => {
            const rect = node.getBoundingClientRect(), css = getComputedStyle(node), canvas = document.createElement('canvas'), context = canvas.getContext('2d')!
            context.font = css.font
            return { x: rect.left + Number.parseFloat(css.paddingLeft) + context.measureText('The ba').width, y: rect.top + Number.parseFloat(css.paddingTop) + Number.parseFloat(css.lineHeight) / 2 }
        })
        await panel.mouse.dblclick(point.x, point.y)
        await expect(lookup(panel)).toBeEnabled(); expect(server.requests).toHaveLength(0)
        await lookup(panel).click(); await expect(panel.locator('main')).toHaveAttribute('data-status', 'completed')
        checkRequest(server, CONTEXTUAL_SOURCE, 4, 8)
    })
})
