import { chooseGeneralGroup, openGeneralGroup } from '../fixtures/options-navigation'
import type { BrowserContext, Locator, Page, TestInfo } from '@playwright/test'
import type { WorkbenchSession } from '@limid/contracts'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { commonMessages } from '../../src/i18n/messages/common'
import { optionsMessages } from '../../src/i18n/messages/options'
import { sidepanelMessages } from '../../src/i18n/messages/sidepanel'
import { nativePublicRows } from '../fixtures/backup-snapshot'
import { expect, expectFreshWorker, stopExtensionWorker, test, retryTranslation } from '../fixtures/extension'
import { MARKDOWN_TEXT, type FixtureServer } from '../fixtures/fixture-server'
import { panelCopyFeedback, reloadWithPanelCopyFeedback } from '../fixtures/panel-copy-feedback'

type CopyControl = Awaited<ReturnType<typeof panelCopyFeedback>>
type Locale = 'en' | 'zh-CN'
const review = resolve('.output/e2e/panel-copy-feedback')
const pictures = resolve('.output/e2e/panel-copy-feedback/screenshots')
const variants = [
    { locale: 'en', theme: 'light', width: 1024 }, { locale: 'en', theme: 'dark', width: 320 },
    { locale: 'zh-CN', theme: 'light', width: 320 }, { locale: 'zh-CN', theme: 'dark', width: 1024 },
] as const
async function workspace(context: BrowserContext, extensionId: string, locale: Locale = 'en') {
    const page = await context.newPage()
    await page.goto(`chrome-extension://${extensionId}/sidepanel.html`)
    await expect(page.locator('#workbench-input')).toBeVisible()
    await expect(page.locator('html')).toHaveAttribute('lang', locale)
    return page
}
const copyTarget = (page: Page) => page.locator('.result-actions button').first()
async function copy(page: Page) { await copyTarget(page).click() }
async function completed(page: Page, server: FixtureServer, count: number) {
    await expect.poll(() => server.requests.length).toBe(count)
    await expect.poll(() => server.requests.at(-1)?.completed).toBe(true)
    await expect(page.locator('main')).toHaveAttribute('data-status', 'completed')
}
async function translate(page: Page, server: FixtureServer, text = 'Panel copy original.', locale: Locale = 'en', count = 1) {
    await page.locator('#workbench-input').fill(text)
    await page.getByRole('button', { name: sidepanelMessages[locale]['run.translate'], exact: true }).click()
    await completed(page, server, count)
}
async function savedSession(page: Page): Promise<WorkbenchSession | undefined> {
    return page.evaluate(async () => {
        const current = await chrome.windows.getCurrent()
        return (await chrome.storage.session.get(`workbench.window.${current.id}`))[`workbench.window.${current.id}`] as WorkbenchSession | undefined
    })
}
async function held(control: CopyControl, count = 1) {
    await expect.poll(async () => (await control.state()).pending.length).toBe(count)
    const id = (await control.state()).pending.at(-1)!
    await expect.poll(async () => (await control.state()).copies.find(item => item.id === id)?.native).not.toBe('pending')
    return id
}
async function noFeedback(page: Page, locale: Locale = 'en') {
    await expect(copyTarget(page)).toHaveText(commonMessages[locale]['action.copy'])
    await expect(page.locator('.copy-feedback')).toHaveCount(0)
}
async function unavailable(page: Page, locale: Locale = 'en') {
    await noCopied(page, locale)
    await expect(page.locator('.result-toolbar > .copy-feedback[role="status"]')).toHaveText(sidepanelMessages[locale]['notice.copyUnavailable'])
}
async function noCopied(page: Page, locale: Locale) { await expect(copyTarget(page)).toHaveText(commonMessages[locale]['action.copy']); await expect(copyTarget(page)).toBeEnabled() }
async function copied(page: Page, locale: Locale = 'en') {
    await expect(copyTarget(page)).toHaveText(commonMessages[locale]['action.copied']); await expect(page.locator('.copy-feedback')).toHaveCount(0)
}
async function keyboardFocus(page: Page, target: Locator) {
    await page.bringToFront(); await target.focus(); await page.keyboard.press('Shift+Tab'); await page.keyboard.press('Tab')
    await expect(target).toBeFocused(); await expect.poll(() => target.evaluate(node => node.matches(':focus-visible'))).toBe(true)
}
function archive(info: TestInfo, evidence: unknown) {
    mkdirSync(review, { recursive: true })
    const path = resolve(review, info.title.replace(/[^a-z0-9-]/gi, '-').replace(/-+/g, '-') + '.json')
    writeFileSync(path, JSON.stringify({ dateUtc: new Date().toISOString(), source: 'isolated Chromium; actual Panel App/Worker/Clipboard; separate pre-native faults', title: info.title, evidence }, null, 2) + '\n')
}

/** Current-format test preparation only; the real client/Worker consumes it into the App. */
async function pending(page: Page, result: string) {
    // This write does not go through the queue of the Worker. A save of the finished draft at the same moment would overwrite it.
    await expect.poll(async () => (await savedSession(page))?.draft?.status).toBe('completed')
    await page.evaluate(async (result) => {
        const current = await chrome.windows.getCurrent()
        const key = `workbench.window.${current.id}`
        const session = (await chrome.storage.session.get(key))[key] as WorkbenchSession | undefined
        await chrome.storage.session.set({ [key]: { ...session, schemaVersion: 2, pending: { id: 'test-pending', createdAt: Date.now(), snapshot: {
            outputRenderingFormat: 'inherit' as const,
            text: 'Received copy original.', sourceLanguage: 'en', targetLanguage: 'ja', providerId: 'e2e', modelId: 'gpt-4o-mini', actionId: 'translate', result, status: 'completed', resultTruncated: false,
        } } } })
    }, result)
    await expect(page.locator('#workbench-input')).toHaveValue('Received copy original.')
    await expect(page.locator('.handoff')).toHaveCount(0)
}

test.describe('Panel Clipboard snapshot and independent feedback', () => {
    test('unmodified native Copy pastes full Markdown into a dedicated webpage and preserves source data', async ({ configureProvider, context, extensionId, serviceWorker, openFixturePage, server }, info) => {
        await configureProvider({ apiKey: 'sk-markdown' })
        const page = await workspace(context, extensionId); await translate(page, server)
        await expect.poll(async () => (await savedSession(page))?.draft?.result).toBe(MARKDOWN_TEXT)
        const before = { local: await serviceWorker.evaluate(() => chrome.storage.local.get(null)), session: await serviceWorker.evaluate(() => chrome.storage.session.get(null)), rows: await nativePublicRows(serviceWorker) }
        await keyboardFocus(page, copyTarget(page)); await page.keyboard.press('Enter'); await copied(page)
        const fixture = await openFixturePage(); await fixture.bringToFront(); await fixture.locator('#ta').fill(''); await fixture.locator('#ta').focus(); await fixture.keyboard.press('Control+V')
        await expect.poll(async () => (await fixture.locator('#ta').inputValue()).replace(/\r\n/g, '\n')).toBe(MARKDOWN_TEXT)
        expect({ local: await serviceWorker.evaluate(() => chrome.storage.local.get(null)), session: await serviceWorker.evaluate(() => chrome.storage.session.get(null)), rows: await nativePublicRows(serviceWorker) }).toEqual(before)
        expect(server.requests).toHaveLength(1)
        archive(info, { clipboardDecorated: false, expectedRaw: MARKDOWN_TEXT, pastedText: await fixture.locator('#ta').inputValue(), sourceUnchanged: true, http: 1 })
    })
    test('held native success records raw text with zero Copy IPC and no new Provider request', async ({ configureProvider, context, extensionId, server }, info) => {
        await configureProvider({ apiKey: 'sk-markdown' })
        const page = await workspace(context, extensionId); await translate(page, server)
        await expect.poll(async () => (await savedSession(page))?.draft?.result).toBe(MARKDOWN_TEXT)
        const control = await panelCopyFeedback(page, extensionId)
        try {
            const before = await control.state(); await control.arm('hold'); await copy(page); const id = await held(control)
            const evidence = await control.state()
            expect(evidence.copies.at(-1)).toMatchObject({ text: MARKDOWN_TEXT, native: 'success', delivered: false }); expect(evidence.nativeCalls).toBe(1)
            expect(evidence.attemptedMessages).toEqual(before.attemptedMessages); await noFeedback(page)
            await control.release(id); await copied(page); expect(server.requests).toHaveLength(1)
            archive(info, await control.state()); await control.restore(); await copy(page); await copied(page)
        } finally { await control.dispose() }
    })
    test('controlled synchronous throw makes zero native writes and manual Copy recovers', async ({ configureProvider, context, extensionId, server }, info) => {
        await configureProvider({ apiKey: 'sk-ok' }); const page = await workspace(context, extensionId); await translate(page, server)
        const control = await panelCopyFeedback(page, extensionId)
        try {
            await control.arm('throw'); await copy(page); await unavailable(page)
            const failure = await control.state(); expect(failure.nativeCalls).toBe(0); expect(failure.pending).toHaveLength(0)
            expect(failure.copies.at(-1)).toMatchObject({ native: 'not-called', delivered: true, mode: 'throw' })
            await copy(page); await copied(page); expect((await control.state()).nativeCalls).toBe(1)
            archive(info, { failure, recovered: await control.state() }); await control.restore()
        } finally { await control.dispose() }
    })
    test('a new pending Copy clears old success and current failure clears only its own next retry', async ({ configureProvider, context, extensionId, server }, info) => {
        await configureProvider({ apiKey: 'sk-ok' }); const page = await workspace(context, extensionId); await translate(page, server)
        await copy(page); await copied(page); const control = await panelCopyFeedback(page, extensionId)
        try {
            await control.arm('reject'); await copy(page); const id = await held(control); await noFeedback(page)
            await control.release(id); await unavailable(page); const failure = await control.state(); expect(failure.nativeCalls).toBe(0)
            await control.arm('hold'); await copy(page); const next = await held(control); await noFeedback(page)
            await control.release(next); await copied(page); archive(info, { failure, recovered: await control.state() }); await control.restore()
        } finally { await control.dispose() }
    })
    for (const old of ['success', 'failure'] as const) for (const latest of ['success', 'failure'] as const) {
        test(`latest ${latest} survives older ${old} on the same Panel result`, async ({ configureProvider, context, extensionId, server }, info) => {
            await configureProvider({ apiKey: 'sk-ok' }); const page = await workspace(context, extensionId); await translate(page, server)
            const control = await panelCopyFeedback(page, extensionId)
            try {
                await control.arm(old === 'success' ? 'hold' : 'reject'); await copy(page); const a = await held(control)
                await control.arm(latest === 'success' ? 'hold' : 'reject'); await copy(page); const b = await held(control, 2)
                await control.release(b); if (latest === 'success') await copied(page); else await unavailable(page)
                await control.release(a); if (latest === 'success') await copied(page); else await unavailable(page)
                expect((await control.state()).nativeCalls).toBe(Number(old === 'success') + Number(latest === 'success'))
                archive(info, await control.state()); await control.restore()
            } finally { await control.dispose() }
        })
    }
    for (const old of ['success', 'failure'] as const) {
        test(`identical Retry rejects old ${old} and new explicit Copy owns the result`, async ({ configureProvider, context, extensionId, server }, info) => {
            await configureProvider({ apiKey: 'sk-ok' }); const page = await workspace(context, extensionId); await translate(page, server)
            const control = await panelCopyFeedback(page, extensionId)
            try {
                await control.arm(old === 'success' ? 'hold' : 'reject'); await copy(page); const id = await held(control)
                await retryTranslation(page); await completed(page, server, 2)
                await control.release(id); await noFeedback(page); await copy(page); await copied(page)
                archive(info, { copy: await control.state(), http: 2, identicalResult: true }); await control.restore()
            } finally { await control.dispose() }
        })
        test(`Clear and navigation do not revive old ${old}`, async ({ configureProvider, context, extensionId, server }, info) => {
            await configureProvider({ apiKey: 'sk-ok' }); const page = await workspace(context, extensionId); await translate(page, server)
            const control = await panelCopyFeedback(page, extensionId)
            try {
                await control.arm(old === 'success' ? 'hold' : 'reject'); await copy(page); const id = await held(control)
                await page.getByRole('button', { name: 'Clear input', exact: true }).click(); await expect(copyTarget(page)).toBeDisabled()
                await page.getByRole('button', { name: 'Back', exact: true }).click(); await control.release(id); await noFeedback(page)
                await copy(page); await copied(page); await page.getByRole('button', { name: 'Forward', exact: true }).click()
                await page.getByRole('button', { name: 'Back', exact: true }).click(); await noFeedback(page)
                expect(server.requests).toHaveLength(1); archive(info, await control.state()); await control.restore()
            } finally { await control.dispose() }
        })
        test(`real handoff consume retires old ${old} and keeps the received result copyable`, async ({ configureProvider, context, extensionId, server }, info) => {
            await configureProvider({ apiKey: 'sk-ok' }); const page = await workspace(context, extensionId); await translate(page, server)
            const control = await panelCopyFeedback(page, extensionId)
            try {
                await control.arm(old === 'success' ? 'hold' : 'reject'); await copy(page); const id = await held(control)
                await pending(page, 'Received result.')
                await expect(page.locator('#workbench-input')).toHaveValue('Received copy original.'); await control.release(id); await noFeedback(page)
                await expect(page.locator('.translation-result')).toHaveText('Received result.')
                await copy(page); await copied(page)
                expect((await control.state()).copies.at(-1)?.text).toBe('Received result.')
                expect(server.requests).toHaveLength(1); archive(info, await control.state()); await control.restore()
            } finally { await control.dispose() }
        })
    }
    for (const status of ['pending', 'copied', 'unavailable'] as const) {
        test(`a new stream delta retires ${status}; next explicit Copy owns the current text`, async ({ configureProvider, context, extensionId, server }, info) => {
            await configureProvider({ apiKey: 'sk-ok' }); const page = await workspace(context, extensionId)
            const control = await panelCopyFeedback(page, extensionId)
            const releaseStream = server.holdNextStream()
            try {
                await page.locator('#workbench-input').fill('Streaming Panel source.'); await page.getByRole('button', { name: 'Translate', exact: true }).click()
                await expect(page.locator('.translation-result')).not.toBeEmpty(); const beforeText = await page.locator('.translation-result').textContent()
                await control.arm(status === 'unavailable' ? 'reject' : 'hold'); await copy(page); const id = await held(control)
                if (status !== 'pending') { await control.release(id); if (status === 'copied') await copied(page); else await unavailable(page) }
                releaseStream()
                await expect.poll(() => page.locator('.translation-result').textContent()).not.toBe(beforeText); await noFeedback(page)
                if (status === 'pending') { await control.release(id); await noFeedback(page) }
                await completed(page, server, 1)
                const partial = await page.locator('.translation-result').textContent(); await copy(page); await copied(page)
                expect((await control.state()).copies.at(-1)?.text).toBe(partial); expect(server.requests).toHaveLength(1)
                archive(info, { copy: await control.state(), currentText: partial, deltaRetiredPreviousFeedback: true }); await control.restore()
            } finally { releaseStream(); await control.dispose() }
        })
    }
    test('early keyboard Stop keeps an identical copied fragment and remains explicitly copyable', async ({ configureProvider, context, extensionId, server }, info) => {
        await configureProvider({ apiKey: 'sk-ok' }); const page = await workspace(context, extensionId)
        const control = await panelCopyFeedback(page, extensionId)
        const releaseStream = server.holdNextStream()
        try {
            await control.arm('hold'); await page.locator('#workbench-input').fill('Stop the live Panel fragment.')
            await page.getByRole('button', { name: 'Translate', exact: true }).click(); await expect(page.locator('.translation-result')).not.toBeEmpty()
            await copyTarget(page).press('Enter'); const id = await held(control)
            await page.getByRole('button', { name: 'Stop', exact: true }).press('Enter'); await expect(page.locator('main')).toHaveAttribute('data-status', 'cancelled')
            await expect.poll(() => server.requests[0]?.aborted).toBe(true)
            const evidence = await control.state(); expect(evidence.copies.at(-1)?.text).toBe(await page.locator('.translation-result').textContent())
            await control.release(id); await copied(page); await copy(page); await copied(page)
            archive(info, { copy: await control.state(), explicitStop: true, nativeParameterUnchangedAtStop: true }); await control.restore()
            expect(server.requests).toHaveLength(1)
        } finally { releaseStream(); await control.dispose() }
    })
    test('restored raw Unicode and C0 snapshot reaches the real API without trimming or DOM conversion', async ({ configureProvider, context, extensionId, server }, info) => {
        await configureProvider({ apiKey: 'sk-ok' }); const page = await workspace(context, extensionId); await translate(page, server)
        const raw = '  **原始**\nTail\u0000end \n'; await pending(page, raw)
        const control = await panelCopyFeedback(page, extensionId)
        try {
            await control.arm('hold'); await copy(page); const id = await held(control); const evidence = await control.state()
            expect(evidence.copies.at(-1)).toMatchObject({ text: raw, native: 'success' })
            await control.release(id); await copied(page); archive(info, { copy: evidence, rawUtf8Base64: Buffer.from(raw).toString('base64'), nativeParameterOnly: true, pasteNotUsedToInferC0: true })
            await control.restore()
        } finally { await control.dispose() }
    })
    test('normal display saves and tabs preserve a current Copy without requests', async ({ configureProvider, context, extensionId, server }, info) => {
        await configureProvider({ apiKey: 'sk-markdown', theme: 'light', language: 'en' }); const page = await workspace(context, extensionId); await translate(page, server)
        await copy(page); await copied(page)
        for (const tab of ['History', 'Vocabulary']) {
            await page.getByRole('button', { name: tab, exact: true }).click(); await expect(page.locator('.copy-feedback')).toHaveCount(0)
            await page.getByRole('button', { name: 'Translate workspace', exact: true }).click(); await copied(page)
        }
        const options = await context.newPage(); await options.goto(`chrome-extension://${extensionId}/options.html`)
        await openGeneralGroup(options, 'speech'); await options.getByLabel('Speech rate', { exact: true }).fill('1.5')
        await chooseGeneralGroup(options, 'appearance')
        await options.locator('input[name="theme"][value="dark"]').check(); await options.getByRole('button', { name: optionsMessages.en['save.button'], exact: true }).click()
        await expect(options.getByRole('button', { name: optionsMessages.en['save.button'], exact: true })).toBeDisabled(); await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
        await copied(page); expect(server.requests).toHaveLength(1); archive(info, { tabs: true, realDisplaySave: true, http: 1 })
    })
    test('real Worker Stop preserves in-memory Copy while reopening does not restore feedback', async ({ configureProvider, context, extensionId, serviceWorker, server }, info) => {
        await configureProvider({ apiKey: 'sk-ok' }); const page = await workspace(context, extensionId); await translate(page, server)
        await copy(page); await copied(page); await stopExtensionWorker(context, serviceWorker, page)
        const waking = await context.newPage(); await waking.goto(`chrome-extension://${extensionId}/options.html`)
        await expectFreshWorker(context, serviceWorker); await waking.close(); await copied(page)
        await expect.poll(async () => (await savedSession(page))?.draft?.status).toBe('completed'); await page.close()
        const reopened = await workspace(context, extensionId); await noFeedback(reopened); expect(server.requests).toHaveLength(1)
        await copy(reopened); await copied(reopened); await retryTranslation(reopened); await completed(reopened, server, 2); await noFeedback(reopened)
        archive(info, { workerStopped: true, copiedRetainedInMemory: true, restoredFeedback: false, explicitCopyAndRetry: true, http: 2 })
    })
    for (const variant of variants) {
        test(`latest Copy failure preserves real draft failure ${variant.locale}-${variant.theme}-${variant.width}`, async ({ configureProvider, context, extensionId, server }, info) => {
            const { locale, theme, width } = variant
            await configureProvider({ apiKey: 'sk-markdown', language: locale, theme }); const page = await workspace(context, extensionId, locale)
            await page.setViewportSize({ width, height: 800 }); await translate(page, server, 'Panel screenshot original.\n第二行原文。', locale)
            await expect.poll(async () => (await savedSession(page))?.draft?.result).toBe(MARKDOWN_TEXT)
            const control = await reloadWithPanelCopyFeedback(page, extensionId, { failNextSave: true })
            try {
                await expect(copyTarget(page)).toBeEnabled()
                await control.arm('hold'); await copy(page); const a = await held(control)
                const draftNotice = page.getByRole('alert').filter({ hasText: sidepanelMessages[locale]['notice.draftNotSaved'] })
                await expect(draftNotice).toBeVisible(); await control.arm('reject'); await copy(page); const b = await held(control, 2)
                await control.release(b); await unavailable(page, locale); await control.release(a); await unavailable(page, locale); await expect(draftNotice).toBeVisible()
                const evidence = await control.state(); expect(evidence.nativeCalls).toBe(1); expect(evidence.saveFailuresBeforeSend).toBe(1)
                expect((evidence.attemptedMessages['workbench.session.save'] ?? 0) - (evidence.forwardedMessages['workbench.session.save'] ?? 0)).toBe(1)
                await control.restore()
                const target = copyTarget(page); await target.scrollIntoViewIfNeeded(); await keyboardFocus(page, target)
                const feedback = page.locator('.copy-feedback')
                // Center both adjacent controls instead of leaving a fractional CSS-pixel edge at the viewport bottom.
                await feedback.evaluate(node => { node.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' }) }); await expect(target).toBeFocused()
                const targetBounds = await target.boundingBox(); const feedbackBounds = await feedback.boundingBox()
                expect(targetBounds).not.toBeNull(); expect(feedbackBounds).not.toBeNull()
                expect(targetBounds!.y).toBeGreaterThanOrEqual(0); expect(targetBounds!.y + targetBounds!.height).toBeLessThanOrEqual(800)
                expect(feedbackBounds!.y).toBeGreaterThanOrEqual(0); expect(feedbackBounds!.y + feedbackBounds!.height).toBeLessThanOrEqual(800)
                await expect(page.locator('html')).toHaveAttribute('data-theme', theme); await expect(page.locator('html')).toHaveAttribute('lang', locale)
                expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
                mkdirSync(pictures, { recursive: true })
                const path = resolve(pictures, `risk-result-unavailable-${locale}-${theme}-${width}.png`)
                await page.screenshot({ path }); const bytes = readFileSync(path)
                archive(info, { copy: evidence, screenshot: { path, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), source: 'controlled E2E; Clipboard/sendMessage/descriptor/global fully restored before capture', locale, theme, width, height: 800, targetBounds, feedbackBounds, state: 'latest unavailable; old native success ignored; focus-visible Copy; draft failure independently present' }, http: 1 })
                await page.keyboard.press('Enter'); await copied(page, locale); await expect(draftNotice).toBeVisible()
                await page.locator('#workbench-input').fill('Normal saved draft after control restoration.')
                await expect.poll(async () => (await savedSession(page))?.draft?.text).toBe('Normal saved draft after control restoration.')
                expect(server.requests).toHaveLength(1)
            } finally { await control.dispose() }
        })
    }
})
