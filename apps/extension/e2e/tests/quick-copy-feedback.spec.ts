import { chooseGeneralGroup, openGeneralGroup } from '../fixtures/options-navigation'
import type { BrowserContext, Locator, Page, TestInfo } from '@playwright/test'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { commonMessages } from '../../src/i18n/messages/common'
import { optionsMessages } from '../../src/i18n/messages/options'
import { quickMessages } from '../../src/i18n/messages/quick'
import { nativePublicRows } from '../fixtures/backup-snapshot'
import { chooseQuickAction, card, expect, expectFreshWorker, selectControlText, selectElementText, stopExtensionWorker, test, trigger, retryTranslation } from '../fixtures/extension'
import { MARKDOWN_TEXT, type FixtureServer } from '../fixtures/fixture-server'
import { quickCopyFeedback } from '../fixtures/quick-copy-feedback'
import { quickSettingsOrder } from '../fixtures/quick-settings-order'

type CopyControl = Awaited<ReturnType<typeof quickCopyFeedback>>
type Locale = 'en' | 'zh-CN'
const review = resolve('.output/e2e/quick-copy-feedback')
const pictures = resolve('.output/e2e/quick-copy-feedback/screenshots')
const variants = [
    { locale: 'en', theme: 'light', width: 1024 }, { locale: 'en', theme: 'dark', width: 320 },
    { locale: 'zh-CN', theme: 'light', width: 320 }, { locale: 'zh-CN', theme: 'dark', width: 1024 },
] as const

async function openCard(page: Page, selector = '#para') {
    await page.bringToFront()
    await page.evaluate(() => { document.getSelection()?.removeAllRanges(); if (document.activeElement instanceof HTMLElement) document.activeElement.blur() })
    await selectElementText(page, selector); await expect(trigger(page)).toBeVisible(); await trigger(page).click(); await expect(card(page)).toBeVisible()
}
async function completed(page: Page, server: FixtureServer, count: number) {
    await expect.poll(() => server.requests.length).toBe(count)
    await expect.poll(() => server.requests.at(-1)?.completed).toBe(true)
    await expect(card(page)).toHaveAttribute('data-status', 'completed')
}
async function expanded(page: Page, locale: Locale = 'en') {
    await expect(card(page).getByRole('button', { name: commonMessages[locale]['action.copy'], exact: true })).toBeVisible()
    await card(page).getByRole('button', { name: quickMessages[locale]['card.expand'], exact: true }).click()
    await expect(card(page)).toHaveAttribute('data-layout', 'standard')
}
async function held(control: CopyControl, count = 1) {
    await expect.poll(async () => (await control.state()).pending.length).toBe(count)
    const state = await control.state()
    const id = state.pending.at(-1)!
    await expect.poll(async () => (await control.state()).copies.find((copy) => copy.id === id)?.native).not.toBe('pending')
    return id
}
async function copy(page: Page, locale: Locale = 'en') {
    const t = commonMessages[locale]
    await card(page).getByRole('button', { name: new RegExp('^(' + t['action.copy'] + '|' + t['action.copied'] + ')$') }).click()
}
async function noFeedback(page: Page, locale: Locale = 'en') {
    await expect(card(page).getByRole('button', { name: commonMessages[locale]['action.copy'], exact: true })).toBeEnabled()
    await expect(card(page).getByRole('status').filter({ hasText: quickMessages[locale]['card.copyUnavailable'] })).toHaveCount(0)
}
async function unavailable(page: Page, locale: Locale = 'en') {
    await expect(card(page).getByRole('button', { name: commonMessages[locale]['action.copy'], exact: true })).toBeEnabled()
    await expect(card(page).getByRole('status').filter({ hasText: quickMessages[locale]['card.copyUnavailable'] })).toHaveCount(1)
}
async function copied(page: Page, locale: Locale = 'en') {
    await expect(card(page).getByRole('button', { name: commonMessages[locale]['action.copied'], exact: true })).toBeEnabled()
    await expect(card(page).getByRole('status').filter({ hasText: quickMessages[locale]['card.copyUnavailable'] })).toHaveCount(0)
}
async function keyboardFocus(page: Page, target: Locator) {
    await page.bringToFront(); await target.focus(); await page.keyboard.press('Shift+Tab'); await page.keyboard.press('Tab')
    await expect(target).toBeFocused()
    await expect.poll(() => target.evaluate((element) => element.matches(':focus-visible'))).toBe(true)
}
function archive(info: TestInfo, evidence: unknown) {
    mkdirSync(review, { recursive: true })
    const path = resolve(review, info.title.replace(/[^a-z0-9-]/gi, '-').replace(/-+/g, '-') + '.json')
    writeFileSync(path, JSON.stringify({ dateUtc: new Date().toISOString(), source: 'isolated Chromium; actual native success / distinct pre-native controlled failure', title: info.title, evidence }, null, 2) + '\n')
}
async function general(context: BrowserContext, extensionId: string, locale: Locale = 'en') {
    const page = await context.newPage()
    await page.goto(`chrome-extension://${extensionId}/options.html`)
    await openGeneralGroup(page, 'speech')
    await expect(page.getByRole('button', { name: optionsMessages[locale]['save.button'], exact: true })).toBeDisabled()
    return page
}
async function save(page: Page, locale: Locale) {
    const target = page.getByRole('button', { name: optionsMessages[locale]['save.button'], exact: true })
    await expect(target).toBeEnabled(); await target.click(); await expect(target).toBeDisabled()
    await expect(page.locator('.save-state')).toHaveText(optionsMessages[locale]['save.saved'])
}

test.describe('Quick Clipboard snapshot and feedback', () => {
    test('unmodified native Copy pastes full Markdown into the dedicated fixture control and preserves storage', async ({ configureProvider, openFixturePage, serviceWorker, server }, info) => {
        await configureProvider({ apiKey: 'sk-markdown', quickCard: { startPinned: true } })
        const page = await openFixturePage('basic')
        await openCard(page); await completed(page, server, 1)
        const before = { local: await serviceWorker.evaluate(() => chrome.storage.local.get(null)), rows: await nativePublicRows(serviceWorker) }
        await keyboardFocus(page, card(page).getByRole('button', { name: 'Copy', exact: true })); await page.keyboard.press('Enter')
        await copied(page)
        await page.locator('#ta').fill(''); await page.locator('#ta').focus(); await page.keyboard.press('Control+V')
        await expect.poll(async () => (await page.locator('#ta').inputValue()).replace(/\r\n/g, '\n')).toBe(MARKDOWN_TEXT)
        expect({ local: await serviceWorker.evaluate(() => chrome.storage.local.get(null)), rows: await nativePublicRows(serviceWorker) }).toEqual(before)
        expect(server.requests).toHaveLength(1)
        archive(info, { clipboardDecorated: false, pastedText: await page.locator('#ta').inputValue(), expectedRaw: MARKDOWN_TEXT, sourceUnchanged: true, http: 1 })
    })

    test('held native success records full raw API text and Copy itself performs zero IPC or Provider calls', async ({ configureProvider, openFixturePage, extensionId, server }, info) => {
        await configureProvider({ apiKey: 'sk-markdown' })
        const page = await openFixturePage(); const control = await quickCopyFeedback(page, extensionId)
        try {
            await openCard(page); await completed(page, server, 1)
            const before = await control.state()
            await control.arm('hold'); await copy(page); const id = await held(control)
            const heldState = await control.state()
            expect(heldState.copies.at(-1)).toMatchObject({ text: MARKDOWN_TEXT, native: 'success', delivered: false })
            expect(heldState.nativeCalls).toBe(1)
            expect(heldState.sendCounts).toEqual(before.sendCounts)
            await noFeedback(page); await control.release(id); await copied(page)
            expect(server.requests).toHaveLength(1)
            archive(info, await control.state()); await control.restore()
            await copy(page); await copied(page)
        } finally { await control.dispose() }
    })

    test('controlled synchronous throw performs zero native writes and a manual next Copy recovers', async ({ configureProvider, openFixturePage, extensionId, server }, info) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const page = await openFixturePage(); const control = await quickCopyFeedback(page, extensionId)
        try {
            await openCard(page); await completed(page, server, 1)
            const before = await control.state()
            await control.arm('throw'); await copy(page); await unavailable(page)
            const failed = await control.state()
            expect(failed.nativeCalls).toBe(0)
            expect(failed.pending).toHaveLength(0)
            expect(failed.copies.at(-1)).toMatchObject({ mode: 'throw', native: 'not-called', delivered: true })
            expect(failed.sendCounts).toEqual(before.sendCounts)
            await copy(page); await copied(page)
            expect((await control.state()).nativeCalls).toBe(1)
            expect(server.requests).toHaveLength(1)
            archive(info, { before, failureBeforeNative: failed, recovered: await control.state() }); await control.restore()
        } finally { await control.dispose() }
    })

    for (const old of ['success', 'failure'] as const) {
        test(`Retry rejects old ${old} for an identical new result`, async ({ configureProvider, openFixturePage, extensionId, server }, info) => {
            await configureProvider({ apiKey: 'sk-ok' })
            const page = await openFixturePage(); const control = await quickCopyFeedback(page, extensionId)
            try {
                await openCard(page); await completed(page, server, 1)
                await control.arm(old === 'success' ? 'hold' : 'reject'); await copy(page); const id = await held(control)
                await retryTranslation(card(page)); await completed(page, server, 2)
                await control.release(id); await noFeedback(page)
                expect((await control.state()).nativeCalls).toBe(old === 'success' ? 1 : 0)
                archive(info, { copy: await control.state(), http: server.requests.length, identicalNewResult: true }); await control.restore()
            } finally { await control.dispose() }
        })

        test(`explicit Action rejects old ${old} before current copy`, async ({ configureProvider, openFixturePage, extensionId, server }, info) => {
            await configureProvider({ apiKey: 'sk-ok' })
            const page = await openFixturePage('editing'); const control = await quickCopyFeedback(page, extensionId)
            try {
                await selectControlText(page, '#ta', 7, 18); await trigger(page).click(); await completed(page, server, 1)
                await control.arm(old === 'success' ? 'hold' : 'reject'); await copy(page); const id = await held(control)
                await chooseQuickAction(card(page), 'polish')
                await completed(page, server, 2); await control.release(id); await noFeedback(page)
                expect(server.requests.at(-1)?.body).toMatchObject({ messages: expect.arrayContaining([expect.objectContaining({ role: 'user' })]) })
                await copy(page); await copied(page)
                archive(info, { copy: await control.state(), http: server.requests.length }); await control.restore()
            } finally { await control.dispose() }
        })
    }

    for (const old of ['success', 'failure'] as const) for (const latest of ['success', 'failure'] as const) {
        test(`latest ${latest} survives older ${old} on the same result`, async ({ configureProvider, openFixturePage, extensionId, server }, info) => {
            await configureProvider({ apiKey: 'sk-ok' })
            const page = await openFixturePage(); const control = await quickCopyFeedback(page, extensionId)
            try {
                await openCard(page); await completed(page, server, 1)
                const before = await control.state()
                await control.arm(old === 'success' ? 'hold' : 'reject'); await copy(page); const a = await held(control)
                await control.arm(latest === 'success' ? 'hold' : 'reject'); await copy(page); const b = await held(control, 2)
                await control.release(b)
                if (latest === 'success') await copied(page); else await unavailable(page)
                await control.release(a)
                if (latest === 'success') await copied(page); else await unavailable(page)
                const evidence = await control.state()
                expect(evidence.nativeCalls).toBe(Number(old === 'success') + Number(latest === 'success'))
                expect(evidence.sendCounts).toEqual(before.sendCounts)
                expect(evidence.copies).toHaveLength(2)
                expect(server.requests).toHaveLength(1)
                archive(info, evidence); await control.restore()
            } finally { await control.dispose() }
        })
    }

    for (const old of ['success', 'failure'] as const) {
        test(`new preparing attempt rejects old ${old} before its settings get returns`, async ({ configureProvider, openFixturePage, extensionId, server }, info) => {
            await configureProvider({ apiKey: 'sk-ok' })
            const page = await openFixturePage(); const order = await quickSettingsOrder(page, extensionId); const control = await quickCopyFeedback(page, extensionId)
            try {
                await openCard(page); await completed(page, server, 1)
                await control.arm(old === 'success' ? 'hold' : 'reject'); await copy(page); const id = await held(control)
                await order.holdGets(); await retryTranslation(card(page))
                await expect.poll(async () => (await order.state()).pendingGets.length).toBe(1)
                await control.release(id); await noFeedback(page)
                expect(server.requests).toHaveLength(1)
                await order.release((await order.state()).pendingGets[0]!); await completed(page, server, 2)
                archive(info, { copy: await control.state(), order: await order.state() }); await control.restore(); await order.restore()
            } finally { await control.dispose(); await order.dispose() }
        })
    }

    test('a new preparing Copy may copy the old visible result but cannot mark the actual new stream', async ({ configureProvider, openFixturePage, extensionId, server }, info) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const page = await openFixturePage(); const order = await quickSettingsOrder(page, extensionId); const control = await quickCopyFeedback(page, extensionId)
        try {
            await openCard(page); await completed(page, server, 1)
            await order.holdGets(); await retryTranslation(card(page))
            await expect.poll(async () => (await order.state()).pendingGets.length).toBe(1)
            await control.arm('hold'); await copy(page); const id = await held(control)
            expect((await control.state()).copies.at(-1)?.text).toBe('敏捷的棕色狐狸跳过了懒狗。')
            await order.release((await order.state()).pendingGets[0]!); await completed(page, server, 2)
            await control.release(id); await noFeedback(page)
            archive(info, { copy: await control.state(), order: await order.state() }); await control.restore(); await order.restore()
        } finally { await control.dispose(); await order.dispose() }
    })

    for (const old of ['success', 'failure'] as const) {
        test(`new pinned content key ignores old ${old}`, async ({ configureProvider, openFixturePage, extensionId, server }, info) => {
            await configureProvider({ apiKey: 'sk-ok', quickCard: { startPinned: true } })
            const page = await openFixturePage('card'); const control = await quickCopyFeedback(page, extensionId)
            try {
                await openCard(page); await completed(page, server, 1)
                await control.arm(old === 'success' ? 'hold' : 'reject'); await copy(page); const id = await held(control)
                const handle = card(page).locator('.ai-card__handle'); await handle.focus()
                for (let i = 0; i < 12; i += 1) await page.keyboard.press('Shift+ArrowRight')
                await openCard(page, '#second'); await completed(page, server, 2)
                await control.release(id); await noFeedback(page)
                archive(info, { copy: await control.state(), http: 2 }); await control.restore()
            } finally { await control.dispose() }
        })
        test(`closed content ignores old ${old} when the same selection opens again`, async ({ configureProvider, openFixturePage, extensionId, server }, info) => {
            await configureProvider({ apiKey: 'sk-ok' })
            const page = await openFixturePage(); const control = await quickCopyFeedback(page, extensionId)
            try {
                await openCard(page); await completed(page, server, 1)
                await control.arm(old === 'success' ? 'hold' : 'reject'); await copy(page); const id = await held(control)
                await card(page).locator('.ai-card__header').getByRole('button', { name: 'Close', exact: true }).click(); await expect(card(page)).toHaveCount(0)
                await control.release(id); await openCard(page); await completed(page, server, 1); await noFeedback(page)
                archive(info, { copy: await control.state(), http: 1 }); await control.restore()
            } finally { await control.dispose() }
        })
    }

    test('native streaming fragment is copied in full, retires after delta, and survives Stop with the same text', async ({ configureProvider, openFixturePage, extensionId, server }, info) => {
        await configureProvider({ apiKey: 'sk-ok', quickCard: { startPinned: true } })
        const page = await openFixturePage(); const control = await quickCopyFeedback(page, extensionId)
        const releaseProvider = server.holdNextStream()
        try {
            await openCard(page); await expect(card(page).locator('.ai-card__text')).toContainText('敏捷')
            await control.arm('hold'); await copy(page); const id = await held(control)
            const fragment = (await control.state()).copies.at(-1)!.text
            expect(fragment.length).toBeGreaterThan(0)
            await control.release(id); await copied(page)
            await releaseProvider.advance()
            await expect.poll(() => card(page).locator('.ai-card__text').textContent()).not.toBe(fragment)
            await noFeedback(page)
            await card(page).getByRole('button', { name: 'Stop', exact: true }).click()
            await expect(card(page)).toHaveAttribute('data-status', 'cancelled')
            await expect.poll(() => server.requests[0]?.aborted).toBe(true)
            await copy(page); await copied(page)
            expect(server.requests).toHaveLength(1)
            archive(info, { copy: await control.state(), copiedStreamingFragment: fragment, stoppedText: await card(page).locator('.ai-card__text').textContent() }); await control.restore()
        } finally { releaseProvider(); await control.dispose() }
    })

    for (const layout of ['standard', 'compact'] as const) {
        test(`${layout} actual expansion and product display Save preserve current native Copy`, async ({ configureProvider, openFixturePage, extensionId, context, server }, info) => {
            await configureProvider({ apiKey: 'sk-markdown', language: 'en', theme: 'light', quickCard: { layout, startPinned: true } })
            const options = await general(context, extensionId); const twin = await general(context, extensionId)
            const page = await openFixturePage(); const control = await quickCopyFeedback(page, extensionId)
            try {
                await openCard(page); await completed(page, server, 1)
                const reads = (await control.state()).sendCounts['settings.projection.get']
                if (layout === 'compact') await expanded(page)
                await control.arm('hold'); await copy(page); const id = await held(control)
                await chooseGeneralGroup(twin, 'translation')
                await twin.getByRole('checkbox', { name: optionsMessages.en['results.markdown'], exact: true }).uncheck()
                await chooseGeneralGroup(twin, 'speech')
                await twin.getByLabel(optionsMessages.en['speech.rate'], { exact: true }).fill('1.5'); await save(twin, 'en')
                await expect(card(page).locator('.ai-card__text')).toHaveText(MARKDOWN_TEXT)
                await control.release(id); await copied(page)
                expect((await control.state()).sendCounts['settings.projection.get']).toBe(reads)
                expect(server.requests).toHaveLength(1)
                await expect(options.getByLabel(optionsMessages.en['speech.rate'], { exact: true })).toHaveValue('1.5')
                archive(info, { copy: await control.state(), layout, actualExpanded: layout === 'compact', http: 1 }); await control.restore()
            } finally { await control.dispose() }
        })
    }

    test('true Worker Stop and reconnect preserve current Copy without automatic Provider replay', async ({ configureProvider, openFixturePage, extensionId, context, serviceWorker, server }, info) => {
        await configureProvider({ apiKey: 'sk-ok', quickCard: { startPinned: true } })
        const page = await openFixturePage(); const control = await quickCopyFeedback(page, extensionId)
        try {
            await openCard(page); await completed(page, server, 1)
            await control.arm('hold'); await copy(page); const id = await held(control)
            await stopExtensionWorker(context, serviceWorker, page); await expectFreshWorker(context, serviceWorker)
            await control.release(id); await copied(page)
            expect(server.requests).toHaveLength(1)
            await retryTranslation(card(page)); await completed(page, server, 2); await noFeedback(page)
            archive(info, { copy: await control.state(), workerStopped: true, explicitRetryOnly: true }); await control.restore()
        } finally { await control.dispose() }
    })

    for (const variant of variants) for (const layout of ['standard', 'compact'] as const) {
        test(`${layout} latest failure ignores old native success ${variant.locale}-${variant.theme}-${variant.width}`, async ({ configureProvider, openFixturePage, extensionId, server }, info) => {
            const { locale, theme, width } = variant
            await configureProvider({ apiKey: 'sk-ok', language: locale, theme, quickCard: { layout, startPinned: true } })
            const page = await openFixturePage('word'); await page.setViewportSize({ width, height: 800 })
            const control = await quickCopyFeedback(page, extensionId)
            try {
                await openCard(page, '#word'); await completed(page, server, 1)
                const before = await control.state()
                if (layout === 'compact') await expanded(page, locale)
                await control.arm('hold'); await copy(page, locale); const a = await held(control)
                await control.arm('reject'); await copy(page, locale); const b = await held(control, 2)
                await control.release(b); await unavailable(page, locale)
                await control.release(a); await unavailable(page, locale)
                const evidence = await control.state()
                expect(evidence.nativeCalls).toBe(1)
                expect(evidence.copies.map((entry) => entry.native)).toEqual(['success', 'not-called'])
                expect(evidence.sendCounts).toEqual(before.sendCounts)
                await control.restore()
                const target = card(page).getByRole('button', { name: commonMessages[locale]['action.copy'], exact: true })
                await keyboardFocus(page, target)
                const bounds = await card(page).boundingBox()
                expect(bounds).not.toBeNull()
                expect(bounds!.x).toBeGreaterThanOrEqual(0); expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width)
                const host = page.locator('limid-quick-ui')
                await expect(host).toHaveAttribute('data-theme', theme); await expect(host).toHaveAttribute('lang', locale)
                mkdirSync(pictures, { recursive: true })
                const path = resolve(pictures, `risk-${layout}-unavailable-${locale}-${theme}-${width}.png`)
                await page.screenshot({ path })
                const bytes = readFileSync(path)
                archive(info, { copy: evidence, screenshot: { path, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), source: 'controlled E2E; API fully restored before capture', locale, theme, width, height: 800, bounds, state: 'latest failure; old success ignored; focus-visible Copy', originalLayout: layout, actualExpanded: layout === 'compact' }, http: 1 })
                await page.keyboard.press('Enter'); await copied(page, locale)
                expect(server.requests).toHaveLength(1)
            } finally { await control.dispose() }
        })
    }
})
