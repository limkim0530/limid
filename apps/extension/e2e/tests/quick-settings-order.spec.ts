import { chooseBackupFile, choosePageSelect } from '../fixtures/page-controls'
import { chooseGeneralGroup, openGeneralGroup } from '../fixtures/options-navigation'
import { runtimeResponseV1Schema, settingsSchema, type Settings } from '@limid/contracts'
import type { BrowserContext, Locator, Page, TestInfo } from '@playwright/test'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { commonMessages } from '../../src/i18n/messages/common'
import { optionsMessages } from '../../src/i18n/messages/options'
import { quickMessages } from '../../src/i18n/messages/quick'
import { chooseQuickAction, card, expect, expectFreshWorker, selectControlText, selectElementText, stopExtensionWorker, test, trigger, retryTranslation, waitForQuickSizing } from '../fixtures/extension'
import { MARKDOWN_TEXT, type FixtureServer } from '../fixtures/fixture-server'
import { expectQuickOriginal } from '../fixtures/quick-original'
import { quickSettingsOrder, type QuickSettingsOrderEvidence } from '../fixtures/quick-settings-order'
import { cleanupSettingsReplies, installSettingsReplies, settingsReplySnapshot } from '../fixtures/settings-replies'

type Locale = 'en' | 'zh-CN'
const review = resolve('.output/e2e/quick-settings-order')
const pictures = resolve('.output/e2e/quick-settings-order/screenshots')
const variants = [
    { locale: 'en', theme: 'light', width: 1024 }, { locale: 'en', theme: 'dark', width: 320 },
    { locale: 'zh-CN', theme: 'light', width: 320 }, { locale: 'zh-CN', theme: 'dark', width: 1024 },
] as const
async function general(context: BrowserContext, extensionId: string, locale: Locale) {
    const page = await context.newPage()
    await installSettingsReplies(page)
    await page.goto(`chrome-extension://${extensionId}/options.html`)
    await openGeneralGroup(page, 'data')
    await expect(page.getByRole('button', { name: optionsMessages[locale]['save.button'], exact: true })).toBeDisabled()
    return page
}
async function saved(page: Page, locale: Locale) {
    const button = page.getByRole('button', { name: optionsMessages[locale]['save.button'], exact: true })
    await expect(button).toBeEnabled(); await button.click(); await expect(button).toBeDisabled()
    await expect(page.locator('.save-state')).toHaveText(optionsMessages[locale]['save.saved'])
}
async function settings(page: Page): Promise<Settings> { return settingsSchema.parse(await page.evaluate(async () => { const stored = await chrome.storage.local.get('settings'); return stored.settings })) }
async function prepared(context: BrowserContext, extensionId: string, layout: 'standard' | 'compact', locale: Locale = 'en', theme: 'light' | 'dark' = 'light') {
    const options = await general(context, extensionId, locale)
    const initial = await settings(options)
    const source = settingsSchema.parse({
        ...initial,
        providers: [...initial.providers, { ...initial.providers[0], id: 'test-next', name: 'next provider', defaultModelId: 'test-next-model', models: [{ id: 'test-next-model', generationPreferences: { reasoning: { mode: 'provider-default' } } }] }],
        actions: [...initial.actions, { outputRenderingFormat: 'inherit' as const, id: 'page-action', kind: 'custom', name: 'Page action', systemTemplate: 'Use the requested language.', userTemplate: '{{text}}\nFrom {{source}} to {{target}}.', overrides: [] }],
        translation: { autoTargets: { first: 'zh-Hans', second: 'en' }, sourceLanguage: 'ja', targetLanguage: 'de' },
        sites: { ...initial.sites, overrides: [{ pattern: '127.0.0.1/pages/*', sourceLanguage: 'en', targetLanguage: 'zh-Hans', actionId: 'page-action' }] },
        speech: { rate: 1, voices: [{ language: 'zh-Hans', voiceURI: 'old-voice' }] },
        appearance: { theme, language: locale, fontSize: 'default', density: 'comfortable', accentColor: null }, quickCard: { layout, startPinned: true, placement: 'selection' },
    })
    const file = { format: 'limid-backup', formatVersion: 2, appVersion: '0.1.0', exportedAt: '2026-11-14T12:00:00.000Z', includesApiKeys: true, settings: source }
    await chooseBackupFile(options.locator('input[type="file"]'), { name: 'current.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(file)) })
    await expect(options.locator('[data-backup-summary]')).toBeVisible()
    await options.locator('[data-backup-summary]').getByRole('button', { name: optionsMessages[locale]['import.run'], exact: true }).click()
    await options.getByRole('button', { name: optionsMessages[locale]['import.runNow'], exact: true }).click()
    await expect(options.locator('[data-backup-results]')).toContainText(optionsMessages[locale]['import.settingsDone'])
    const twin = await general(context, extensionId, locale)
    return { options, twin, source }
}
async function preferNext(page: Page, locale: Locale, markdown = false, rate = '2') {
    const t = optionsMessages[locale]
    await page.getByRole('button', { name: t['nav.providers'], exact: true }).click()
    await choosePageSelect(page.getByRole('combobox', { name: t['providers.choose'], exact: true }), { label: 'next provider' })
    await page.getByRole('button', { name: t['providers.setDefault'], exact: true }).click()
    await openGeneralGroup(page, 'speech')
    await page.getByLabel(t['speech.rate'], { exact: true }).fill(rate)
    await chooseGeneralGroup(page, 'translation')
    await page.getByRole('checkbox', { name: t['results.markdown'], exact: true }).setChecked(markdown)
    await saved(page, locale)
}
async function openCard(page: Page, selector = '#word') {
    await page.bringToFront()
    await page.evaluate(() => { document.getSelection()?.removeAllRanges(); if (document.activeElement instanceof HTMLElement) document.activeElement.blur() })
    await selectElementText(page, selector); await expect(trigger(page)).toBeVisible(); await trigger(page).click(); await expect(card(page)).toBeVisible()
}
async function completed(page: Page, server: FixtureServer, count: number) {
    await expect.poll(() => server.requests.length).toBe(count)
    await expect.poll(() => server.requests.at(-1)?.completed).toBe(true)
    await expect(card(page)).toHaveAttribute('data-status', 'completed')
}
async function pending(control: Awaited<ReturnType<typeof quickSettingsOrder>>, count = 1) {
    await expect.poll(async () => (await control.state()).pendingGets.length).toBe(count)
    return (await control.state()).pendingGets.at(-1)!
}
async function plain(page: Page) { await expect(card(page).locator('.ai-card__text')).toHaveText(MARKDOWN_TEXT); await expect(card(page).locator('.ai-card__text strong')).toHaveCount(0) }
function verifyPageInput(evidence: QuickSettingsOrderEvidence, text = 'Serendipity', provider = 'e2e', model = 'gpt-4o-mini', action = 'page-action', forceRefresh = false) {
    expect(evidence.translationInputs.at(-1)).toEqual({ text, sourceLanguage: 'en', targetLanguage: 'zh-Hans', actionId: action, providerId: provider, modelId: model, ...(forceRefresh ? { forceRefresh: true } : {}) })
    for (const response of evidence.responses) {
        expect(runtimeResponseV1Schema.safeParse(response.original).success).toBe(true)
        expect(response.request).toMatchObject({ type: 'settings.projection.get', payload: { path: expect.stringMatching(/^\/pages\//) } })
    }
}
function archive(info: TestInfo, evidence: unknown) {
    mkdirSync(review, { recursive: true })
    writeFileSync(resolve(review, info.title.replace(/[^a-z0-9-]/gi, '_') + '.json'), JSON.stringify({ test: info.title, checkedAt: new Date().toISOString(), build: 'chrome-mv3-e2e', source: 'Verified extension isolated world; held actual completed Worker gets and native Port events', evidence }, null, 2) + '\n')
}
async function picture(page: Page, target: Locator, variant: typeof variants[number], layout: string, info: TestInfo) {
    await page.bringToFront(); await target.focus(); await page.keyboard.press('Shift+Tab'); await page.keyboard.press('Tab'); await expect(target).toBeFocused()
    expect(await target.evaluate((node) => node.matches(':focus-visible'))).toBe(true)
    const bounds = await card(page).boundingBox()
    expect(bounds).not.toBeNull(); expect(bounds!.x).toBeGreaterThanOrEqual(0); expect(bounds!.y).toBeGreaterThanOrEqual(0)
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(variant.width + 1); expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(801)
    await expect(page.locator('limid-quick-ui')).toHaveAttribute('lang', variant.locale)
    await expect(page.locator('limid-quick-ui')).toHaveAttribute('data-theme', variant.theme)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    mkdirSync(pictures, { recursive: true })
    const name = `risk-${layout}-preferences-${variant.locale}-${variant.theme}-${variant.width}.png`
    const path = resolve(pictures, name)
    await page.screenshot({ path }); await info.attach(name, { path, contentType: 'image/png' })
    const data = readFileSync(path)
    return { name, path, ...variant, height: 800, layout, bounds, bytes: data.length, sha256: createHash('sha256').update(data).digest('hex'), controlsRestoredBeforeCapture: true, source: 'chrome-mv3-e2e controlled legal ordering' }
}

test.describe('native Quick settings adoption order', () => {
    for (const layout of ['standard', 'compact'] as const) for (const phase of ['initial', 'retry'] as const) {
        test(`${layout} ${phase} keeps a newer native Port display while using the held get site languages, Action and old Provider`, async ({ configureProvider, context, extensionId, openFixturePage, server }, info) => {
            await configureProvider({ apiKey: 'sk-markdown', language: 'en' })
            const { options, twin } = await prepared(context, extensionId, layout)
            const page = await openFixturePage('word'); const control = await quickSettingsOrder(page, extensionId)
            try {
                if (phase === 'retry') { await openCard(page); await completed(page, server, 1); await expect.poll(async () => (await control.state()).messages.length).toBeGreaterThan(0) }
                await control.holdGets()
                if (phase === 'initial') await openCard(page)
                else {
                    if (layout === 'compact') await control.repeatCurrent()
                    await retryTranslation(card(page))
                }
                const id = await pending(control)
                const beforeCount = phase === 'initial' ? 0 : 1
                expect(server.requests).toHaveLength(beforeCount)
                await preferNext(twin, 'en')
                await chooseGeneralGroup(options, 'speech')
                await expect(options.getByLabel('Speech rate', { exact: true })).toHaveValue('2')
                await expect.poll(async () => (await control.state()).messages.some((message) => JSON.stringify(message.original).includes('test-next-model'))).toBe(true)
                expect(server.requests).toHaveLength(beforeCount)
                await control.release(id); await completed(page, server, beforeCount + 1); await plain(page)
                await expect(card(page)).toContainText('Settings updated.')
                const first = await control.state(); verifyPageInput(first, 'Serendipity', 'e2e', 'gpt-4o-mini', 'page-action', phase === 'retry')
                expect(server.requests.at(-1)?.body).toMatchObject({ model: 'gpt-4o-mini' })
                expect(server.requests.every((request) => request.completed && !request.aborted)).toBe(true)
                if (layout === 'compact') await card(page).getByRole('button', { name: quickMessages.en['card.expand'], exact: true }).click()
                await card(page).getByRole('button', { name: 'Listen', exact: true }).click()
                await expect.poll(async () => (await control.state()).speech.length).toBeGreaterThan(0)
                const evidence = await control.state()
                expect(evidence.speech.every((request) => request.rate === 2 && request.lang === 'zh-CN')).toBe(true)
                expect(evidence.translationInputs).toHaveLength(beforeCount + 1); expect(evidence.sendCounts['settings.projection.get']).toBe(beforeCount + 1)
                archive(info, { evidence, actualHttp: server.requests, options: await settingsReplySnapshot(options), twin: await settingsReplySnapshot(twin), speechParametersOnly: true })
                await control.restore(); expect(await cleanupSettingsReplies(options)).toBe(true); expect(await cleanupSettingsReplies(twin)).toBe(true)
            } finally { await control.dispose() }
        })
    }

    for (const newer of ['success', 'failure'] as const) for (const older of ['success', 'failure'] as const) {
        test(`latest native get ${newer} owns the UI after an older ${older}`, async ({ configureProvider, context, extensionId, openFixturePage, server }, info) => {
            await configureProvider({ apiKey: 'sk-markdown', language: 'en' })
            const { options, twin } = await prepared(context, extensionId, 'standard')
            const page = await openFixturePage('word'); const control = await quickSettingsOrder(page, extensionId)
            try {
                await control.holdGets(); await openCard(page); const oldId = await pending(control)
                await control.holdGets(); await retryTranslation(card(page)); const newId = await pending(control, 2)
                await control.release(newId, newer)
                if (newer === 'success') await completed(page, server, 1)
                else { await expect(card(page).getByRole('alert')).toContainText('Could not read extension settings'); expect(server.requests).toHaveLength(0) }
                const code = card(page).locator('code[data-lang="js"]')
                if (newer === 'success') {
                    await expect(code).toHaveAttribute('data-enhanced', 'code')
                    // The current native word query also settles before the old get's inertness snapshot.
                    await expect(card(page).getByRole('button', { name: 'Save word', exact: true })).toBeEnabled()
                }
                await waitForQuickSizing(page)
                const before = await card(page).innerHTML()
                await control.release(oldId, older); await expect.poll(async () => (await control.state()).pendingGets.length).toBe(0)
                await expect.poll(() => card(page).innerHTML()).toBe(before)
                expect(server.requests).toHaveLength(newer === 'success' ? 1 : 0)
                archive(info, { evidence: await control.state(), actualHttp: server.requests, oldFinallyInert: true })
                await control.restore(); await cleanupSettingsReplies(options); await cleanupSettingsReplies(twin)
            } finally { await control.dispose() }
        })
    }

    test('repeated current Port has no hint, a real settings change prompts, and explicit Retry clears it', async ({ configureProvider, context, extensionId, openFixturePage, server }, info) => {
        await configureProvider({ apiKey: 'sk-markdown', language: 'en' })
        const { options, twin } = await prepared(context, extensionId, 'standard')
        const page = await openFixturePage('word'); const control = await quickSettingsOrder(page, extensionId)
        try {
            await control.holdInitialPorts(); await control.holdGets(); await openCard(page); const id = await pending(control)
            await expect.poll(async () => (await control.state()).messages.filter((message) => message.heldInitial).length).toBe(2)
            await preferNext(twin, 'en')
            await expect.poll(async () => (await control.state()).messages.some((message) => JSON.stringify(message.original).includes('test-next-model'))).toBe(true)
            expect(await control.discardInitialPorts()).toBe(2)
            await control.release(id); await completed(page, server, 1); await plain(page)
            await expect(card(page)).not.toContainText('Settings updated.')
            await control.repeatCurrent(); await expect(card(page)).not.toContainText('Settings updated.'); expect(server.requests).toHaveLength(1)
            await openGeneralGroup(twin, 'speech')
            await twin.getByLabel(optionsMessages.en['speech.rate'], { exact: true }).fill('1.5')
            await saved(twin, 'en')
            await expect(card(page)).toContainText('Settings updated.')
            await control.repeatCurrent(); await expect(card(page)).toContainText('Settings updated.')
            await retryTranslation(card(page)); await completed(page, server, 2)
            await expect(card(page)).not.toContainText('Settings updated.')
            const evidence = await control.state(); verifyPageInput(evidence, 'Serendipity', 'test-next', 'test-next-model', 'page-action', true)
            archive(info, { evidence, actualHttp: server.requests, initialWorkerMessagesIntentionallyHeldThenDiscarded: true })
            await control.restore(); await cleanupSettingsReplies(options); await cleanupSettingsReplies(twin)
        } finally { await control.dispose() }
    })

    test('invalid current get stays failed after a legal Port and only explicit Retry requests', async ({ configureProvider, context, extensionId, openFixturePage, server }, info) => {
        await configureProvider({ apiKey: 'sk-markdown', language: 'en' })
        const { options, twin } = await prepared(context, extensionId, 'standard')
        const page = await openFixturePage('word'); const control = await quickSettingsOrder(page, extensionId)
        try {
            await control.holdGets(); await openCard(page); const id = await pending(control)
            await preferNext(twin, 'en'); await control.release(id, 'invalid')
            await expect(card(page).getByRole('alert')).toContainText('Could not read extension settings'); expect(server.requests).toHaveLength(0)
            await control.repeatCurrent(); expect(server.requests).toHaveLength(0)
            await retryTranslation(card(page)); await completed(page, server, 1)
            const evidence = await control.state(); verifyPageInput(evidence, 'Serendipity', 'test-next', 'test-next-model', 'page-action', true)
            archive(info, { evidence, actualHttp: server.requests, invalidProjectionZeroStart: true })
            await control.restore(); await cleanupSettingsReplies(options); await cleanupSettingsReplies(twin)
        } finally { await control.dispose() }
    })

    test('pinned content replacement retires held gets, preserves card display and close retires both', async ({ configureProvider, context, extensionId, openFixturePage, server }, info) => {
        await configureProvider({ apiKey: 'sk-markdown', language: 'en' })
        const { options, twin } = await prepared(context, extensionId, 'standard')
        const page = await openFixturePage('card'); const control = await quickSettingsOrder(page, extensionId)
        try {
            await control.holdGets(); await openCard(page, '#para'); const id = await pending(control); await control.capture()
            // Move the pinned card away from the next paragraph before making a real mouse selection.
            await card(page).locator('.ai-card__handle').focus()
            for (let step = 0; step < 12; step += 1) await page.keyboard.press('Shift+ArrowRight')
            await openCard(page, '#second'); await completed(page, server, 1)
            // The current vocabulary lookup settles independently of translation and held Settings reads.
            await expect(card(page).getByRole('button', { name: 'Save word', exact: true })).toBeEnabled()
            const before = await card(page).innerHTML()
            const result = await card(page).locator('.ai-card__result').innerHTML(), current = await control.state()
            await control.release(id); await expect.poll(() => card(page).innerHTML()).toBe(before)
            await control.fireCaptured(); await expect(card(page)).not.toContainText('Settings updated.')
            await expectQuickOriginal(card(page), 'A second sentence for the pinned card.')
            expect(await card(page).locator('.ai-card__result').innerHTML()).toBe(result)
            expect((await control.state()).settingsConnects).toBe(current.settingsConnects)
            expect((await control.state()).translationInputs).toHaveLength(1)
            verifyPageInput(await control.state(), 'A second sentence for the pinned card.')
            await control.clearCaptured(); await control.capture(); await control.holdGets(); await retryTranslation(card(page)); const closeId = await pending(control)
            await card(page).locator('.ai-card__header-actions button[aria-label="Close"]').click(); await expect(card(page)).toHaveCount(0)
            const closed = await control.state()
            await control.release(closeId); await control.fireCaptured(); await expect(card(page)).toHaveCount(0); expect(server.requests).toHaveLength(1)
            expect((await control.state()).settingsConnects).toBe(closed.settingsConnects)
            archive(info, { evidence: await control.state(), actualHttp: server.requests, oldContentGetInert: true, cardDisplaySurvivesContent: true, contentAndCloseInvalidation: true })
            await control.restore(); await cleanupSettingsReplies(options); await cleanupSettingsReplies(twin)
        } finally { await control.dispose() }
    })

    test('explicit control Action changes preserve the display subscription and its first-Port hint', async ({ configureProvider, context, extensionId, openFixturePage, server }, info) => {
        await configureProvider({ apiKey: 'sk-markdown', language: 'en' })
        const { options, twin } = await prepared(context, extensionId, 'standard')
        const page = await openFixturePage('card'); const control = await quickSettingsOrder(page, extensionId)
        try {
            await selectControlText(page, '#ta', 0, 9); await expect(trigger(page)).toBeVisible(); await trigger(page).click(); await completed(page, server, 1)
            const previous = (await control.state()).activePorts
            await control.holdGets(); await chooseQuickAction(card(page), 'polish'); const id = await pending(control)
            await preferNext(twin, 'en'); await control.release(id); await completed(page, server, 2); await plain(page)
            await expect(card(page)).toContainText('Settings updated.')
            const evidence = await control.state(); verifyPageInput(evidence, 'Some text', 'e2e', 'gpt-4o-mini', 'polish')
            expect(evidence.activePorts.filter((port) => previous.includes(port))).toHaveLength(1)
            archive(info, { evidence, actualHttp: server.requests, sameDisplaySubscription: true })
            await control.restore(); await cleanupSettingsReplies(options); await cleanupSettingsReplies(twin)
        } finally { await control.dispose() }
    })

    test('a real Worker Stop reconnects settings without another Provider request until explicit Retry', async ({ configureProvider, context, extensionId, openFixturePage, server, serviceWorker }, info) => {
        test.setTimeout(90000)
        await configureProvider({ apiKey: 'sk-markdown', language: 'en' })
        const { options, twin } = await prepared(context, extensionId, 'standard')
        const page = await openFixturePage('word'); const control = await quickSettingsOrder(page, extensionId)
        try {
            await openCard(page); await completed(page, server, 1)
            const before = await control.state()
            await stopExtensionWorker(context, serviceWorker, options); await expectFreshWorker(context, serviceWorker)
            await expect.poll(async () => (await control.state()).settingsConnects).toBeGreaterThan(before.settingsConnects)
            await expect.poll(async () => (await control.state()).activePorts.length).toBe(2)
            await expect.poll(async () => {
                const current = await control.state()
                return current.activePorts.every(id => !before.activePorts.includes(id) && current.messages.some(message => message.portId === id))
            }).toBe(true)
            await expect(card(page)).not.toContainText('Settings updated.')
            expect(server.requests).toHaveLength(1); expect((await control.state()).translationInputs).toHaveLength(1)
            await retryTranslation(card(page)); await completed(page, server, 2)
            await card(page).getByRole('button', { name: 'Save word', exact: true }).click(); await expect(card(page).getByRole('button', { name: 'Saved', exact: true })).toBeVisible()
            expect(server.requests).toHaveLength(2)
            archive(info, { evidence: await control.state(), actualHttp: server.requests, actualWorkerStopped: true, vocabularySignalNoTranslation: true })
            await control.restore(); await cleanupSettingsReplies(options); await cleanupSettingsReplies(twin)
        } finally { await control.dispose() }
    })

    for (const variant of variants) for (const layout of ['standard', 'compact'] as const) {
        test(`legal order screenshot ${layout} ${variant.locale} ${variant.theme} ${variant.width}`, async ({ configureProvider, context, extensionId, openFixturePage, server }, info) => {
            await configureProvider({ apiKey: 'sk-markdown', language: variant.locale, theme: variant.theme })
            const { options, twin } = await prepared(context, extensionId, layout, variant.locale, variant.theme)
            const page = await openFixturePage('word'); await page.setViewportSize({ width: variant.width, height: 800 })
            const control = await quickSettingsOrder(page, extensionId)
            try {
                await control.holdGets(); await openCard(page); const id = await pending(control)
                await preferNext(twin, variant.locale); await control.release(id); await completed(page, server, 1); await plain(page)
                await expect(card(page)).toContainText(variant.locale === 'en' ? 'Settings updated.' : '设置已更新')
                const evidence = await control.state(); verifyPageInput(evidence)
                await control.restore()
                const target = layout === 'standard' ? card(page).getByRole('button', { name: commonMessages[variant.locale]['action.copy'], exact: true }) : card(page).locator('.ai-card__handle')
                const screenshot = await picture(page, target, variant, layout, info)
                archive(info, { evidence, actualHttp: server.requests, screenshot })
                await cleanupSettingsReplies(options); await cleanupSettingsReplies(twin)
            } finally { await control.dispose() }
        })
    }
})
