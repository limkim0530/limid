import { choosePageSelect } from '../fixtures/page-controls'
import type { BrowserContext, Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { card, dragSelectInControl, expect, test as extensionTest, trigger, waitForKernelReady } from '../fixtures/extension'
import { assertBfcacheInitial, assertBfcacheRestored, attachBfcacheReport, observeBfcachePage } from '../fixtures/bfcache'
import type { BfcacheSnapshot } from '../fixtures/bfcache-observer'
import { openFrameCard, selectFrameText, waitForFramePolicyApplication, type FramePolicyApplication } from '../fixtures/frame-context'
import { openPageContextGroup, pageContextView } from '../fixtures/page-context-lookup'
import { withPreparationDiagnostics } from '../fixtures/native-preparation-diagnostics'

interface Checkpoint { document: BfcacheSnapshot; policy: FramePolicyApplication }
interface CacheFixture {
    page: Page
    goto(name: 'a' | 'b'): Promise<Checkpoint>
    take(label: string): Promise<Checkpoint>
    restore(before: Checkpoint, direction: 'back' | 'forward', enabled?: boolean): Promise<Checkpoint>
    record(label: string, value: unknown): void
}

const test = extensionTest.extend<{ cache: CacheFixture }>({
    cache: async ({ context, extensionId, server, backForwardCache }, use, testInfo) => {
        const page = await context.newPage(), observer = await observeBfcachePage(page, [server.pageUrl('bfcache-a'), server.pageUrl('bfcache-b')])
        const records: { label: string; value: unknown }[] = []
        const record = (label: string, value: unknown): void => {
            if (records.length >= 24) throw new Error('Cache test exceeded its bounded checkpoint count')
            records.push({ label, value })
        }
        const take = async (label: string): Promise<Checkpoint> => {
            const policy = await waitForFramePolicyApplication(page, page.mainFrame(), extensionId)
            const checkpoint = { document: await observer.snapshot(), policy }
            record(label, checkpoint)
            return checkpoint
        }
        try {
            await use({ page, record, take,
                async goto(name) {
                    await page.goto(server.pageUrl('bfcache-' + name))
                    await page.bringToFront()
                    await waitForKernelReady(page, extensionId)
                    await expect.poll(async () => (await observer.snapshot()).events.at(-1)?.type).toBe('pageshow')
                    const checkpoint = await take('initial-' + name)
                    assertBfcacheInitial(checkpoint.document)
                    return checkpoint
                },
                async restore(before, direction, enabled = true) {
                    await page.bringToFront()
                    if (direction === 'back') await page.goBack({ waitUntil: 'commit' })
                    else await page.goForward({ waitUntil: 'commit' })
                    await expect(page).toHaveURL(before.document.url)
                    await waitForKernelReady(page, extensionId)
                    await expect.poll(async () => (await observer.snapshot()).events.at(-1)?.type).toBe('pageshow')
                    const document = await observer.snapshot()
                    record('native-' + direction, document)
                    assertBfcacheRestored(before.document, document)
                    const policy = await waitForFramePolicyApplication(page, page.mainFrame(), extensionId, { afterSerial: before.policy.serial, enabled })
                    const checkpoint = { document, policy }
                    record('adopted-' + direction, checkpoint)
                    await expect(card(page)).toHaveCount(0); await expect(trigger(page)).toHaveCount(0)
                    return checkpoint
                },
            })
        } finally {
            try {
                if (!page.isClosed()) {
                    try { record('final-current-document', await observer.snapshot()) }
                    catch (error) { record('final-observation-error', error instanceof Error ? error.message : String(error)) }
                }
                await attachBfcacheReport(testInfo, {
                    testId: testInfo.testId, title: testInfo.title, repeat: testInfo.repeatEachIndex,
                    browser: context.browser()?.version(), head: execFileSync('git', ['rev-parse', 'HEAD'], { windowsHide: true }).toString().trim(),
                    backForwardCache, status: testInfo.status, errors: testInfo.errors.map(error => error.message), records,
                    requests: server.requests.map(request => ({ protocol: request.protocol, url: request.url, aborted: request.aborted, completed: request.completed })),
                })
            } finally { await observer.dispose() }
        }
    },
})

async function optionsPage(context: BrowserContext, extensionId: string): Promise<Page> {
    const page = await context.newPage()
    await page.goto(`chrome-extension://${extensionId}/options.html`)
    await expect(page.locator('[data-settings-destination="sites"]')).toBeVisible()
    return page
}

async function data(page: Page) {
    return page.evaluate(async () => {
        const history: { payload: { items: unknown[] } } = await chrome.runtime.sendMessage({ version: 1, type: 'history.list', payload: { limit: 100 } })
        const vocabulary: { payload: { items: unknown[] } } = await chrome.runtime.sendMessage({ version: 1, type: 'vocabulary.list', payload: { limit: 100 } })
        return { local: await chrome.storage.local.get(null), session: await chrome.storage.session.get(null), history: history.payload.items, vocabulary: vocabulary.payload.items }
    })
}

async function savePause(options: Page, paused: boolean): Promise<void> {
    await options.bringToFront()
    await options.locator('[data-settings-destination="sites"]').click()
    await options.getByRole('checkbox', { name: 'Pause selection translation everywhere', exact: true }).setChecked(paused)
    await save(options)
}

async function save(options: Page): Promise<void> {
    const button = options.getByRole('button', { name: /^(Save changes|保存更改)$/ })
    await expect(button).toBeEnabled(); await button.click(); await expect(button).toBeDisabled()
}

async function completed(page: Page, storage: Page, count: number): Promise<string> {
    await expect(card(page)).toHaveAttribute('data-status', 'completed')
    await expect.poll(async () => (await data(storage)).history.length).toBe(count)
    return (await card(page).locator('.ai-card__result').textContent() ?? '').trim()
}

async function selectControl(page: Page): Promise<void> {
    await page.bringToFront()
    // A restored, blurred control can restore its old range on focus, turning the drag into native text dragging.
    await page.locator('#field').click({ position: { x: 4, y: 12 } })
    await page.keyboard.press('Control+Home')
    await expect.poll(() => page.locator('#field').evaluate((field: HTMLTextAreaElement) => [field.selectionStart, field.selectionEnd])).toEqual([0, 0])
    const offsets = await page.locator('#field').evaluate(element => {
        const style = getComputedStyle(element), canvas = document.createElement('canvas'), measurement = canvas.getContext('2d')!
        measurement.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
        const left = Number.parseFloat(style.borderLeftWidth) + Number.parseFloat(style.paddingLeft)
        return { start: left + measurement.measureText('Before ').width, end: left + measurement.measureText('Before hello world').width }
    })
    await dragSelectInControl(page, '#field', offsets.start, offsets.end)
    await expect.poll(() => page.locator('#field').evaluate((field: HTMLTextAreaElement) => field.value.slice(field.selectionStart, field.selectionEnd))).toBe('hello world')
}

const strings = (value: unknown): string[] => typeof value === 'string' ? [value] : value && typeof value === 'object' ? Object.values(value).flatMap(strings) : []

test.describe('native root bfcache', () => {
    test.use({ backForwardCache: true })

    test('both original documents adopt policy on every back/forward round without reviving cards or requests', async ({ cache, configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-session', theme: 'light', language: 'en', quickCard: { startPinned: true } })
        const storage = await optionsPage(context, extensionId), page = cache.page
        await cache.goto('a')
        await selectFrameText(page, page.mainFrame()); await openFrameCard(page.mainFrame()); await completed(page, storage, 1)
        let a = await cache.take('a-before-leaving')
        await cache.goto('b')
        await selectFrameText(page, page.mainFrame(), '#second'); await openFrameCard(page.mainFrame()); await completed(page, storage, 2)
        let b = await cache.take('b-before-leaving')
        const baseline = await data(storage)
        for (let round = 0; round < 2; round++) {
            a = await cache.restore(a, 'back'); expect(await data(storage)).toEqual(baseline)
            b = await cache.restore(b, 'forward'); expect(await data(storage)).toEqual(baseline)
            expect(server.requests).toHaveLength(2)
        }
        cache.record('restore-side-effects', { providerRequests: 0, currentDataEqual: true, rounds: 2 })
        await selectFrameText(page, page.mainFrame(), '#third'); await openFrameCard(page.mainFrame()); await completed(page, storage, 3)
        await expect(card(page).getByRole('button', { name: 'Back', exact: true })).toHaveCount(0)
        expect(server.requests).toHaveLength(3)
    })

    test('a completed pinned standard card is retired when Options pauses its cached original document', async ({ cache, configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-session', theme: 'light', language: 'en', quickCard: { startPinned: true } })
        const storage = await optionsPage(context, extensionId), page = cache.page
        await cache.goto('a')
        await selectFrameText(page, page.mainFrame()); await openFrameCard(page.mainFrame()); await completed(page, storage, 1)
        await expect(card(page).locator('.ai-card__pin')).toHaveAttribute('aria-pressed', 'true')
        const a = await cache.take('pinned-a-before-leaving')
        await cache.goto('b'); await savePause(storage, true)
        const baseline = await data(storage)
        await cache.restore(a, 'back', false)
        await selectFrameText(page, page.mainFrame())
        await expect(trigger(page)).toHaveCount(0); await expect(card(page)).toHaveCount(0)
        await expect(page.locator('#text')).toHaveText('The bank lends money.')
        expect(await data(storage)).toEqual(baseline); expect(server.requests).toHaveLength(1)
        cache.record('pause-return', { enabled: false, originalHistoryPreserved: true, currentDataEqual: true, providerRequests: 0 })
    })

    test('a paused cached selection stays idle until a fresh gesture uses current compact, language and site defaults', async ({ cache, configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-session', theme: 'light', language: 'en', quickCard: { layout: 'compact' } })
        const storage = await optionsPage(context, extensionId), page = cache.page
        await savePause(storage, true); await cache.goto('a')
        const oldSelection = await selectFrameText(page, page.mainFrame())
        await expect(trigger(page)).toHaveCount(0)
        const a = await cache.take('paused-a-with-original-selection')
        await cache.goto('b'); await storage.bringToFront()
        await storage.locator('[data-settings-destination="sites"]').click()
        await storage.getByRole('checkbox', { name: 'Pause selection translation everywhere', exact: true }).uncheck()
        await storage.getByRole('textbox', { name: 'Site for preferences', exact: true }).fill('127.0.0.1/pages/bfcache-a')
        await storage.getByRole('button', { name: 'Add site preference', exact: true }).click()
        const preference = storage.locator('.site-override')
        await choosePageSelect(preference.getByRole('combobox', { name: 'Source language', exact: true }), 'en')
        await choosePageSelect(preference.getByRole('combobox', { name: 'Target language', exact: true }), 'ja')
        await choosePageSelect(preference.getByRole('combobox', { name: 'Translate on selection', exact: true }), 'true')
        await choosePageSelect(preference.getByRole('combobox', { name: 'Card theme', exact: true }), 'dark')
        await storage.locator('[data-settings-destination="appearance"]').click()
        await choosePageSelect(storage.getByRole('combobox', { name: 'Interface language', exact: true }), 'zh-CN')
        await save(storage)
        const baseline = await data(storage)
        await cache.restore(a, 'back')
        expect(await page.evaluate(() => document.getSelection()?.toString())).toBe(oldSelection)
        expect(await data(storage)).toEqual(baseline); expect(server.requests).toHaveLength(0)
        cache.record('enable-return', { retainedSelection: oldSelection.length, currentDataEqual: true, providerRequests: 0 })
        const fresh = await selectFrameText(page, page.mainFrame(), '#second')
        await completed(page, storage, 1)
        await expect(card(page)).toHaveAttribute('data-layout', 'compact')
        await expect(page.locator('limid-quick-ui')).toHaveAttribute('data-theme', 'dark')
        await expect(page.locator('limid-quick-ui')).toHaveAttribute('lang', 'zh-CN')
        await expect(card(page).getByRole('button', { name: '复制', exact: true })).toBeVisible()
        expect(server.requests).toHaveLength(1)
        expect(strings(server.requests[0]?.body).some(value => value.includes('Japanese'))).toBe(true)
        expect(strings(server.requests[0]?.body).some(value => value.split('\n').at(-1) === fresh)).toBe(true)
        cache.record('fresh-current-defaults', { providerRequests: 1, sourceLanguage: 'en', targetLanguage: 'ja', layout: 'compact', locale: 'zh-CN', theme: 'dark' })
    })

    test('pagehide aborts the held original stream and a cached return cannot revive its late result', async ({ cache, configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-ok', language: 'en' })
        const storage = await optionsPage(context, extensionId), page = cache.page, releases: (() => void)[] = []
        try {
            await cache.goto('a'); releases.push(server.holdNextStream())
            await selectFrameText(page, page.mainFrame()); await openFrameCard(page.mainFrame())
            await expect(card(page)).toHaveAttribute('data-status', 'streaming')
            await expect(card(page).locator('.ai-card__result')).toContainText('敏捷')
            const a = await cache.take('live-a-before-leaving')
            await cache.goto('b')
            await expect.poll(() => server.requests[0]?.aborted).toBe(true)
            releases[0]!()
            const baseline = await data(storage)
            expect(baseline.history).toHaveLength(0); expect(server.requests[0]?.completed).toBe(false)
            await cache.restore(a, 'back')
            expect(await data(storage)).toEqual(baseline); expect(server.requests).toHaveLength(1)
            cache.record('old-stream-return', { oldRequestAborted: true, currentDataEqual: true, providerRequests: 0 })
            releases.push(server.holdNextStream())
            await selectFrameText(page, page.mainFrame(), '#second'); await openFrameCard(page.mainFrame())
            await expect(card(page)).toHaveAttribute('data-status', 'streaming')
            await card(page).getByRole('button', { name: 'Stop', exact: true }).click()
            await expect(card(page)).toHaveAttribute('data-status', 'cancelled')
            await expect.poll(() => server.requests[1]?.aborted).toBe(true)
            expect(server.requests).toHaveLength(2)
            cache.record('new-explicit-stop', { providerRequests: 1, aborted: true })
        } finally { for (const release of releases) release() }
    })

    test('the original textarea and retired DOM capabilities survive only as data until a new native control selection', async ({ cache, configureProvider, context, extensionId, server }, testInfo) => {
        await configureProvider({ apiKey: 'sk-ok', language: 'en', quickCard: { startPinned: true } })
        const storage = await optionsPage(context, extensionId), page = cache.page
        await cache.goto('a'); await selectControl(page); await openFrameCard(page.mainFrame()); await completed(page, storage, 1)
        await expect(card(page).getByRole('button', { name: 'Write at cursor', exact: true })).toBeEnabled()
        await openPageContextGroup(page); await expect(pageContextView(page)).toBeEnabled()
        const a = await cache.take('control-a-before-leaving')
        await cache.goto('b'); const baseline = await data(storage)
        await cache.restore(a, 'back')
        await expect(page.locator('#field')).toHaveValue('Before hello world after')
        expect(await data(storage)).toEqual(baseline); expect(server.requests).toHaveLength(1)
        cache.record('control-return', { originalValuePreserved: true, oldCardCount: 0, currentDataEqual: true, providerRequests: 0, writebacks: 0 })
        await withPreparationDiagnostics({ enabled: true, page, selector: '#field', testInfo, case: 'control-textarea', origin: 'natural',
            expectedText: 'hello world', presentation: { language: 'en', theme: 'light' }, requests: () => server.requests }, async marker => {
            await selectControl(page)
            marker?.mark('card-open-start'); await openFrameCard(page.mainFrame()); marker?.mark('card-open-complete')
        })
        const result = await completed(page, storage, 1)
        await expect(card(page).getByRole('button', { name: 'Write at cursor', exact: true })).toBeEnabled()
        await openPageContextGroup(page); await expect(pageContextView(page)).toBeEnabled()
        await card(page).getByRole('button', { name: 'Write at cursor', exact: true }).click()
        await expect(page.locator('#field')).toHaveValue('Before ' + result + ' after')
        expect(server.requests).toHaveLength(1)
        cache.record('new-control-capabilities', { providerRequests: 0, writebacks: 1, newContextEntryEnabled: true })
    })
})

test.describe('default cache-disabled negative control', () => {
    test.use({ backForwardCache: false })
    test('ordinary native back reloads and the actual helper refuses to call it a bfcache restoration', async ({ cache, configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-ok', language: 'en' })
        const storage = await optionsPage(context, extensionId), page = cache.page
        const a = await cache.goto('a'); await cache.goto('b'); const baseline = await data(storage)
        await page.goBack({ waitUntil: 'commit' }); await waitForKernelReady(page, extensionId)
        await expect(page).toHaveURL(a.document.url)
        const returned = await cache.take('default-reloaded-a')
        assertBfcacheInitial(returned.document)
        expect(returned.document.token).not.toBe(a.document.token); expect(returned.document.timeOrigin).not.toBe(a.document.timeOrigin)
        expect(() => assertBfcacheRestored(a.document, returned.document)).toThrow('original cache document')
        expect(await data(storage)).toEqual(baseline); expect(server.requests).toHaveLength(0)
        cache.record('negative-control', { backForwardCache: false, helperRejected: true, trustedPersisted: false, providerRequests: 0, currentDataEqual: true })
    })
})
