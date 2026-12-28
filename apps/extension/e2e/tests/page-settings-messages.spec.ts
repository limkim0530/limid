import { chooseGeneralGroup, openGeneralGroup  } from '../fixtures/options-navigation'
import { runtimeResponseV1Schema } from '@limid/contracts'
import type { BrowserContext, Locator, Page, TestInfo } from '@playwright/test'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { optionsMessages } from '../../src/i18n/messages/options'
import { card, expect, expectFreshWorker, selectElementText, stopExtensionWorker, test, trigger, retryTranslation } from '../fixtures/extension'
import { pageSettingsMessages, type MessageFault, type PageSettingsEvidence } from '../fixtures/page-settings-messages'
import { cleanupSettingsReplies, installSettingsReplies, settingsReplySnapshot } from '../fixtures/settings-replies'
import { timerClock } from '../fixtures/timer-clock'

const review = resolve('.output/e2e/page-settings-messages')
const screenshots = resolve('.output/e2e/page-settings-messages/screenshots')
type Locale = 'en' | 'zh-CN'
async function general(context: BrowserContext, extensionId: string, locale: Locale = 'en') {
    const page = await context.newPage()
    await installSettingsReplies(page)
    await page.goto(`chrome-extension://${extensionId}/options.html`)
    await openGeneralGroup(page, 'data')
    await expect(page.locator('[data-backup-segment="export"]')).not.toContainText(/count unknown|条数未知/)
    await chooseGeneralGroup(page, 'speech')
    await expect(page.getByRole('button', { name: optionsMessages[locale]['save.button'], exact: true })).toBeDisabled()
    return page
}
async function save(page: Page, locale: Locale = 'en') {
    const button = page.getByRole('button', { name: optionsMessages[locale]['save.button'], exact: true })
    await expect(button).toBeEnabled()
    await button.click()
    await expect(button).toBeDisabled()
    await expect(page.locator('.save-state')).toHaveText(optionsMessages[locale]['save.saved'])
}
async function openCard(page: Page, selector = '#word') {
    await page.bringToFront()
    await page.evaluate(() => { document.getSelection()?.removeAllRanges(); if (document.activeElement instanceof HTMLElement) document.activeElement.blur() })
    await selectElementText(page, selector)
    await expect(trigger(page)).toBeVisible()
    await trigger(page).click()
    await expect(card(page)).toBeVisible()
}
async function sources(page: Page) {
    return page.evaluate(async () => {
        const opening = indexedDB.open('limid', 3)
        opening.onupgradeneeded = () => opening.transaction?.abort()
        const db = await new Promise<IDBDatabase>((resolve, reject) => { opening.onsuccess = () => resolve(opening.result); opening.onerror = () => reject(opening.error ?? new Error('Database open failed')) })
        try {
            const tx = db.transaction(['history', 'vocabulary'], 'readonly')
            const done = new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error ?? new Error('Read transaction aborted')) })
            const rows = (name: string) => new Promise<unknown[]>((resolve, reject) => { const request = tx.objectStore(name).getAll(); request.onsuccess = () => resolve(request.result as unknown[]); request.onerror = () => reject(request.error ?? new Error('Store read failed')) })
            const [history, vocabulary] = await Promise.all([rows('history'), rows('vocabulary')])
            await done
            return { history, vocabulary, settings: (await chrome.storage.local.get('settings')).settings }
        } finally { db.close() }
    })
}
function archive(info: TestInfo, evidence: unknown) {
    mkdirSync(review, { recursive: true })
    writeFileSync(resolve(review, info.title.replace(/[^a-z0-9-]/gi, '_') + '.json'), JSON.stringify({ test: info.title, date: new Date().toISOString(), build: 'chrome-mv3-e2e', source: 'Verified extension isolated world; actual Worker replies with bounded fault transformations', evidence }, null, 2) + '\n')
}
function originalResponses(evidence: PageSettingsEvidence) {
    expect(evidence.responses.length).toBeGreaterThan(0)
    for (const record of evidence.responses) expect(runtimeResponseV1Schema.safeParse(record.original).success).toBe(true)
}
async function keyboardFocus(page: Page, target: Locator) {
    await page.bringToFront()
    await target.focus()
    await page.keyboard.press('Shift+Tab')
    await page.keyboard.press('Tab')
    await expect(target).toBeFocused()
    expect(await target.evaluate((node) => node.matches(':focus-visible'))).toBe(true)
}
async function picture(page: Page, target: Locator, variant: { locale: Locale; theme: 'light' | 'dark'; width: number }, kind: string, info: TestInfo) {
    await keyboardFocus(page, target)
    const bounds = await card(page).boundingBox()
    expect(bounds).not.toBeNull()
    expect(bounds!.x).toBeGreaterThanOrEqual(0)
    expect(bounds!.y).toBeGreaterThanOrEqual(0)
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(variant.width + 1)
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(801)
    await expect(page.locator('limid-quick-ui')).toHaveAttribute('lang', variant.locale)
    await expect(page.locator('limid-quick-ui')).toHaveAttribute('data-theme', variant.theme)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    mkdirSync(screenshots, { recursive: true })
    const name = `risk-${kind}-${variant.locale}-${variant.theme}-${variant.width}.png`
    const path = resolve(screenshots, name)
    await page.screenshot({ path })
    const bytes = readFileSync(path)
    await info.attach(name, { path, contentType: 'image/png' })
    return { name, path, ...variant, height: 800, kind, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), bounds, build: 'chrome-mv3-e2e', controlsRestoredBeforeCapture: true }
}

test.describe('native complete page settings and Port ownership', () => {
    const badPolicies: MessageFault[] = [
        { path: 'payload.enabled', kind: 'missing' }, { path: 'payload.theme', kind: 'value', value: 'neon' },
        { path: 'payload.locale', kind: 'value', value: 'auto' }, { path: 'payload.inputControls', kind: 'missing' },
        { path: 'payload.autoOpen', kind: 'missing' }, { path: 'payload.card', kind: 'missing' },
        { path: 'payload.card.layout', kind: 'value', value: 'mini' }, { path: 'payload.card.startPinned', kind: 'missing' },
        { path: 'payload.card.placement', kind: 'value', value: 'corner' }, { path: 'payload.card.position', kind: 'value', value: null },
    ]
    for (const fault of badPolicies) {
        test(`invalid policy ${fault.path} keeps manual fallback UI, blocks a disabled source and obeys the next valid policy`, async ({ configureProvider, context, extensionId, openFixturePage, server }, info) => {
            await configureProvider({ apiKey: 'sk-ok', excludedSites: ['127.0.0.1'], language: 'en', theme: 'dark', autoOpen: true, quickCard: { layout: 'compact', startPinned: true, placement: 'remembered' } })
            const options = await general(context, extensionId)
            const page = await openFixturePage('word')
            const errors: string[] = []
            page.on('pageerror', (error) => { errors.push(error.message) })
            const control = await pageSettingsMessages(page, extensionId)
            try {
                const before = await sources(options)
                await control.armResponse('site-policy.get', fault)
                await chooseGeneralGroup(options, 'appearance')
                await options.locator('input[name="theme"][value="light"]').check()
                await save(options)
                await expect.poll(async () => (await control.state()).responses.length).toBe(1)
                const clock = await timerClock(page, extensionId, { delays: [300, 500], frames: true })
                await selectElementText(page, '#word')
                await expect(trigger(page)).toBeVisible()
                await clock.runFor(500)
                await expect(card(page)).toHaveCount(0)
                expect(server.requests).toHaveLength(0)
                expect((await control.state()).translationStarts).toBe(0)
                await clock.dispose()
                await trigger(page).click()
                await expect(card(page)).toHaveAttribute('data-layout', 'standard')
                await expect(page.locator('limid-quick-ui')).toHaveAttribute('lang', 'en')
                await expect(page.locator('limid-quick-ui')).not.toHaveAttribute('data-theme', /.+/)
                await expect(card(page)).toHaveAttribute('data-status', 'failed')
                await expect(card(page).locator('[data-code="CONFIG_INVALID"]')).toContainText('Selection translation is disabled here.')
                expect(server.requests).toHaveLength(0)
                const evidence = await control.state()
                originalResponses(evidence)
                expect(evidence.responses[0]!.original).toMatchObject({ type: 'site-policy', payload: { enabled: false, autoOpen: false, card: { layout: 'compact', startPinned: true } } })
                await chooseGeneralGroup(options, 'appearance')
                await options.locator('input[name="theme"][value="dark"]').check()
                await save(options)
                await expect(card(page)).toHaveCount(0)
                expect(server.requests).toHaveLength(0)
                const after = await sources(options)
                expect(after.history).toEqual(before.history)
                expect(after.vocabulary).toEqual(before.vocabulary)
                expect(errors).toEqual([])
                archive(info, { evidence, before, after, optionsRequests: await settingsReplySnapshot(options), providerRequests: server.requests.length, completeFailOpen: true, disabledSourceBlocked: true, zeroProviderAndBookkeeping: true, legalDisabledClosedCard: true, noAutoTranslation: true })
                await control.restore()
                expect(await cleanupSettingsReplies(options)).toBe(true)
            } finally { await control.dispose() }
        })
    }

    for (const fault of [
        { path: 'payload', kind: 'value', value: {} }, { path: 'payload.speech', kind: 'missing' },
        { path: 'payload.rendering.markdown', kind: 'value', value: 'yes' }, { path: 'payload.pageAction', kind: 'value', value: null },
    ] satisfies MessageFault[]) {
        test(`invalid projection ${fault.path} fails before translation and restores on explicit Retry`, async ({ configureProvider, context, extensionId, openFixturePage, server }, info) => {
            await configureProvider({ apiKey: 'sk-ok', language: 'en' })
            const options = await general(context, extensionId)
            const page = await openFixturePage('word')
            const control = await pageSettingsMessages(page, extensionId)
            const errors: string[] = []
            page.on('pageerror', (error) => { errors.push(error.message) })
            try {
                const before = await sources(options)
                await control.armResponse('settings.projection.get', fault)
                await openCard(page)
                await expect(card(page).getByRole('alert')).toContainText('Could not read extension settings')
                expect((await control.state()).translationStarts).toBe(0)
                expect(server.requests).toHaveLength(0)
                expect(await sources(options)).toEqual(before)
                const evidence = await control.state()
                originalResponses(evidence)
                await card(page).getByRole('button', { name: 'Open settings', exact: true }).click()
                expect((await control.state()).sendCounts['options.open']).toBe(1)
                expect(server.requests).toHaveLength(0)
                await retryTranslation(card(page))
                await expect(card(page)).toHaveAttribute('data-status', 'completed', { timeout: 15000 })
                expect((await control.state()).translationStarts).toBe(1)
                expect(server.requests).toHaveLength(1)
                expect(errors).toEqual([])
                archive(info, { evidence, before, after: await sources(options), providerRequests: server.requests.length, invalidProjectionZeroStart: true, explicitRetryOneStart: true })
                await control.restore()
                expect(await cleanupSettingsReplies(options)).toBe(true)
            } finally { await control.dispose() }
        })
    }

    for (const layout of ['standard', 'compact'] as const) {
        test(`${layout} ignores bad Port projection, preserves current card display across new content and retires callbacks on Worker Stop`, async ({ configureProvider, context, extensionId, openFixturePage, serviceWorker, server }, info) => {
            test.setTimeout(90000)
            await configureProvider({ apiKey: 'sk-markdown', language: 'en', quickCard: { layout, startPinned: true } })
            const options = await general(context, extensionId)
            const page = await openFixturePage('word')
            const control = await pageSettingsMessages(page, extensionId)
            const errors: string[] = []
            page.on('pageerror', (error) => { errors.push(error.message) })
            try {
                await openCard(page)
                await expect(card(page)).toHaveAttribute('data-status', 'completed', { timeout: 15000 })
                await expect(card(page).getByRole('heading', { name: 'Title', level: 1, exact: true })).toBeVisible()
                await expect.poll(async () => (await control.state()).activePortIds.length).toBe(2)
                const before = await sources(options)
                const initial = await control.state()
                await control.armPort({ path: 'payload.speech.rate', kind: 'value', value: 9 })
                await options.getByLabel('Speech rate', { exact: true }).fill('2')
                await chooseGeneralGroup(options, 'translation')
                await options.getByRole('checkbox', { name: 'Render Markdown in results', exact: true }).uncheck()
                await save(options)
                await expect.poll(async () => (await control.state()).messages.some((record) => record.fault !== undefined)).toBe(true)
                await expect(card(page).getByRole('heading', { name: 'Title', level: 1, exact: true })).toBeVisible()
                await expect(card(page)).not.toContainText('Settings updated.')
                expect((await control.state()).sendCounts['vocabulary.lookup']).toBe(initial.sendCounts['vocabulary.lookup'])
                expect(server.requests).toHaveLength(1)
                const afterBad = await sources(options)
                expect(afterBad.history).toEqual(before.history)
                expect(afterBad.vocabulary).toEqual(before.vocabulary)
                const badEvidence = await control.state()
                for (const record of badEvidence.messages) if (record.fault) expect(runtimeResponseV1Schema.safeParse(record.original).success).toBe(true)
                await control.armPort()
                await chooseGeneralGroup(options, 'speech')
                await options.getByLabel('Speech rate', { exact: true }).fill('1.3')
                await save(options)
                await expect(card(page)).toContainText('Settings updated.')
                await expect(card(page).getByRole('heading', { name: 'Title', level: 1, exact: true })).toHaveCount(0)
                if (layout === 'compact') await card(page).getByRole('button', { name: 'Show the full card', exact: true }).click()
                await card(page).getByRole('button', { name: 'Save word', exact: true }).click()
                await expect(card(page).getByRole('button', { name: 'Saved', exact: true })).toBeVisible()
                await expect.poll(async () => (await control.state()).messages.some((record) => (record.original as { type?: string }).type === 'vocabulary.changed')).toBe(true)
                // The complete body can fill the viewport; move horizontally to uncover the actual word.
                await card(page).locator('.ai-card__handle').press('Shift+ArrowRight')
                await card(page).locator('.ai-card__handle').press('Shift+ArrowRight')
                const wordBox = (await page.locator('#word').boundingBox())!
                expect((await card(page).boundingBox())!.x).toBeGreaterThan(wordBox.x + wordBox.width)
                const capturedIds = await control.capture()
                await page.locator('#word').evaluate((node) => { node.textContent = 'Coincidence' })
                await openCard(page)
                if (layout === 'standard') {
                    await expect(card(page).getByRole('textbox', { name: 'Original text (read only)', exact: true })).toHaveValue('Coincidence')
                }
                await expect.poll(async () => (await control.state()).translationStarts).toBe(2)
                // The card keeps one display Port; the old content's vocabulary subscription retires.
                await expect.poll(async () => (await control.state()).activePortIds.filter((id) => capturedIds.includes(id)).length).toBe(1)
                await expect(card(page)).toHaveAttribute('data-status', 'completed', { timeout: 15000 })
                const current = await control.state()
                const sourcesCurrent = await sources(options)
                await control.fireCaptured('projection', { path: 'payload.rendering.markdown', kind: 'value', value: true })
                await control.fireCaptured('vocabulary')
                await expect(card(page).getByRole('heading', { name: 'Title', level: 1, exact: true })).toBeVisible()
                const afterCurrentDisplay = await control.state()
                expect(afterCurrentDisplay.settingsConnects).toBe(current.settingsConnects)
                expect(afterCurrentDisplay.sendCounts['vocabulary.lookup']).toBe(current.sendCounts['vocabulary.lookup'])
                expect(await sources(options)).toEqual(sourcesCurrent)
                expect(server.requests).toHaveLength(2)
                // A disconnect on that still-current display Port reconnects once and adopts the native latest settings.
                await control.fireCaptured('disconnect')
                await expect.poll(async () => (await control.state()).settingsConnects).toBe(current.settingsConnects + 1)
                await expect(card(page).getByRole('heading', { name: 'Title', level: 1, exact: true })).toHaveCount(0)
                expect(server.requests).toHaveLength(2)
                await control.capture()
                const beforeStop = await control.state()
                await stopExtensionWorker(context, serviceWorker, page)
                await expectFreshWorker(context, serviceWorker)
                await expect.poll(async () => (await control.state()).settingsConnects).toBe(beforeStop.settingsConnects + 2)
                const afterStop = await control.state()
                expect(afterStop.settingsDisconnects).toBe(beforeStop.settingsDisconnects + 2)
                const clock = await timerClock(page, extensionId, { delays: [100, 250, 500, 1000], frames: true })
                await control.fireCaptured('projection', { path: 'payload.rendering.markdown', kind: 'value', value: true })
                await control.fireCaptured('disconnect')
                await clock.runFor(1100)
                expect((await control.state()).settingsConnects).toBe(afterStop.settingsConnects)
                expect(server.requests).toHaveLength(2)
                await clock.dispose()
                await retryTranslation(card(page))
                await expect.poll(() => server.requests[2]?.completed, { timeout: 15000 }).toBe(true)
                await expect(card(page)).toHaveAttribute('data-status', 'completed', { timeout: 15000 })
                expect(server.requests).toHaveLength(3)
                expect((await control.state()).translationStarts).toBe(3)
                expect(errors).toEqual([])
                archive(info, { badEvidence, initial, afterBad, afterCurrentDisplay, beforeStop, afterStop, final: await control.state(), providerRequests: server.requests.length, nativeVocabularySignal: true, currentCardDisplaySurvivesContent: true, retiredVocabularyCallbacksInert: true, currentDisplayDisconnectReconnectsOnce: true, staleCallbacksAfterWorkerStopInert: true, workerStopNoReplay: true, optionsRequests: await settingsReplySnapshot(options) })
                await control.restore()
                expect(await cleanupSettingsReplies(options)).toBe(true)
            } finally { await control.dispose() }
        })
    }

    for (const variant of [
        { locale: 'en', theme: 'light', width: 1024 }, { locale: 'en', theme: 'dark', width: 320 },
        { locale: 'zh-CN', theme: 'light', width: 320 }, { locale: 'zh-CN', theme: 'dark', width: 1024 },
    ] as const) {
        test(`safe standard error and unchanged compact result screenshots ${variant.locale} ${variant.theme} ${variant.width}`, async ({ configureProvider, context, extensionId, openFixturePage, server }, info) => {
            await configureProvider({ apiKey: 'sk-markdown', language: variant.locale, theme: variant.theme })
            const options = await general(context, extensionId, variant.locale)
            const page = await openFixturePage('word')
            await page.setViewportSize({ width: variant.width, height: 800 })
            const oneShot = await pageSettingsMessages(page, extensionId)
            let pushed: Awaited<ReturnType<typeof pageSettingsMessages>> | undefined
            try {
                await oneShot.armResponse('settings.projection.get', { path: 'payload.speech', kind: 'missing' })
                await openCard(page)
                await expect(card(page).getByRole('alert')).toContainText(variant.locale === 'en' ? 'Could not read extension settings' : '无法读取扩展设置')
                expect(server.requests).toHaveLength(0)
                const errorEvidence = await oneShot.state()
                originalResponses(errorEvidence)
                await oneShot.restore()
                const firstImage = await picture(page, card(page).getByRole('button', { name: variant.locale === 'en' ? 'Open settings' : '打开设置', exact: true }), variant, 'standard-error', info)
                await card(page).locator('.ai-card__header').getByRole('button', { name: variant.locale === 'en' ? 'Close' : '关闭', exact: true }).click()
                await chooseGeneralGroup(options, 'selection')
                await options.getByRole('checkbox', { name: optionsMessages[variant.locale]['selection.simpleMode'], exact: true }).check()
                await save(options, variant.locale)
                pushed = await pageSettingsMessages(page, extensionId)
                await openCard(page)
                await expect(card(page)).toHaveAttribute('data-layout', 'compact')
                await expect(card(page)).toHaveAttribute('data-status', 'completed', { timeout: 15000 })
                await pushed.armPort({ path: 'payload.speech.rate', kind: 'value', value: 9 })
                await chooseGeneralGroup(options, 'speech')
                await options.getByLabel(optionsMessages[variant.locale]['speech.rate'], { exact: true }).fill('2')
                await save(options, variant.locale)
                await expect.poll(async () => (await pushed!.state()).messages.some((record) => record.fault !== undefined)).toBe(true)
                await expect(card(page).getByRole('heading', { name: 'Title', level: 1, exact: true })).toBeVisible()
                await expect(card(page)).not.toContainText(variant.locale === 'en' ? 'Settings updated.' : '设置已更新')
                const portEvidence = await pushed.state()
                expect(server.requests).toHaveLength(1)
                await pushed.restore()
                const secondImage = await picture(page, card(page).locator('.ai-card__handle'), variant, 'compact-unchanged', info)
                expect(await cleanupSettingsReplies(options)).toBe(true)
                archive(info, { images: [firstImage, secondImage], errorEvidence, portEvidence, nativeControlsCleared: true, providerRequests: server.requests.length })
            } finally { if (pushed) await pushed.dispose(); await oneShot.dispose() }
        })
    }
})
