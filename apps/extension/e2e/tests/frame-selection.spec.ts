import { choosePageSelect } from '../fixtures/page-controls'
import type { Frame, Page, Worker } from '@playwright/test'
import type { Settings } from '@limid/contracts'
import { chooseQuickAction, expect, expectFreshWorker, stopExtensionWorker, retryTranslation } from '../fixtures/extension'
import { test } from '../fixtures/frame-test'
import { expectKernelReady, frameCard, frameTrigger, nativeFrameTarget, openFrameCard, selectFrameControl, selectFrameText, sendFrameRequest, waitForFrameKernelReady, waitForFramePolicy, withKernelWorld } from '../fixtures/frame-context'
import { FRAME_CONTROL_VALUE, frameText } from '../fixtures/frame-page'
import { chooseSettingsRadio, openGeneralGroup  } from '../fixtures/options-navigation'
import { withBlankFrameSelectionDiagnostics } from '../fixtures/frame-selection-diagnostics'
import { readPreparationReport, withPreparationDiagnostics } from '../fixtures/native-preparation-diagnostics'
import { timerClock } from '../fixtures/timer-clock'
import { AUTO_OPEN_SETTLE_MS, AUTO_OPEN_DOUBLE_CLICK_SETTLE_MS } from '../../src/features/selection/auto-open'

const RESULT = '敏捷的棕色狐狸跳过了懒狗。'
const rawPrompt = (body: unknown): string => JSON.stringify(body)
async function completed(frame: Frame): Promise<void> { await expect(frameCard(frame)).toHaveAttribute('data-status', 'completed', { timeout: 15_000 }) }
async function command(worker: Worker, tabId: number): Promise<void> {
    await worker.evaluate(async tabId => {
        await (globalThis as unknown as { __limidE2E: { command: (command: string, tab: { id: number }) => Promise<void> } }).__limidE2E.command('translate-selection', { id: tabId })
    }, tabId)
}
async function options(page: Page, extensionId: string): Promise<Page> {
    const result = await page.context().newPage()
    await result.goto(`chrome-extension://${extensionId}/options.html`)
    await openGeneralGroup(result, 'sites')
    return result
}
async function save(page: Page): Promise<void> { await page.getByRole('button', { name: 'Save changes', exact: true }).click(); await expect(page.getByRole('button', { name: 'Save changes', exact: true })).toBeDisabled() }
async function addRule(page: Page, value: string, included = false): Promise<void> {
    await page.getByRole('textbox', { name: included ? 'Site to allow' : 'Site to exclude', exact: true }).fill(value)
    await page.getByRole('region', { name: 'Site settings', exact: true }).getByRole('button', { name: included ? 'Add allowed site' : 'Add', exact: true }).click()
}

async function clickPageControl(page: Page, selector: string): Promise<void> {
    const control = page.locator(selector)
    await control.scrollIntoViewIfNeeded()
    // The parent compositor must paint a large scroll before a pointer can target an OOPIF's former screen position.
    await page.evaluate(() => new Promise<void>(resolve => {
        requestAnimationFrame(() => { requestAnimationFrame(() => { resolve() }) })
    }))
    await control.click()
}

async function policy(page: Page, frame: Frame, extensionId: string): Promise<{ enabled: boolean; inputControls: boolean; autoOpen: boolean; theme: string }> {
    const response = await sendFrameRequest(page, frame, extensionId, { version: 1, type: 'site-policy.get' }) as { payload: { enabled: boolean; inputControls: boolean; autoOpen: boolean; theme: string } }
    return response.payload
}
async function preference(page: Page, pattern: string) {
    await page.getByRole('textbox', { name: 'Site for preferences', exact: true }).fill(pattern)
    await page.getByRole('button', { name: 'Add site preference', exact: true }).click()
    return page.getByRole('group', { name: pattern, exact: true })
}
async function workspace(page: Page, extensionId: string): Promise<Page> {
    const panel = await page.context().newPage()
    await panel.goto('chrome-extension://' + extensionId + '/sidepanel.html')
    await expect(panel.getByRole('textbox', { name: 'Original', exact: true })).toBeVisible()
    return panel
}
async function menu(worker: Worker, target: { tabId: number; frameId: number; windowId: number }, text: string, frameUrl: string): Promise<void> {
    await worker.evaluate(async ({ target, text, frameUrl }) => {
        const hooks = (globalThis as unknown as { __limidE2E: { contextMenuClick: (info: unknown, tab: unknown) => Promise<void> } }).__limidE2E
        await hooks.contextMenuClick({ menuItemId: 'limid.translate-selection', frameId: target.frameId, frameUrl, selectionText: text },
            { id: target.tabId, windowId: target.windowId })
    }, { target, text, frameUrl })
}

test.describe('native document selection', () => {
    for (const [name, label] of [['same', 'Same'], ['cross', 'Cross'], ['nested', 'Nested'], ['blank', 'Blank'], ['srcdoc', 'Srcdoc'], ['trusted', 'Trusted sandbox']] as const) {
        test(`selects only ${name} text in its own document and uses one Worker request`, async ({ configureProvider, framePage, extensionId, server }, testInfo) => {
            await configureProvider({ apiKey: 'sk-ok', language: 'en' })
            const page = await framePage.open(), frame = framePage.frame(page, name)
            await waitForFrameKernelReady(page, frame, extensionId)
            await withBlankFrameSelectionDiagnostics({ enabled: name === 'blank', page, frame, extensionId, testInfo, origin: 'natural', expectedText: frameText(label), presentation: { language: 'en', theme: 'system' } }, async marker => {
                expect(await selectFrameText(page, frame, '#text', marker)).toBe(frameText(label))
                await openFrameCard(frame, marker)
                await completed(frame)
            })
            expect(server.requests).toHaveLength(1)
            expect(rawPrompt(server.requests[0]?.body)).toContain(frameText(label).replaceAll('\n', '\\n'))
            for (const other of page.frames().filter(candidate => candidate !== frame)) await expect(frameCard(other)).toHaveCount(0)
            await expect(frameCard(frame).locator('.ai-card__text')).toHaveText(RESULT)
            const projection = await sendFrameRequest(page, frame, extensionId, { version: 1, type: 'settings.projection.get' })
            for (const privateField of ['frameId', 'documentId', 'parentDocumentId', '127.0.0.1', 'localhost', 'parent-and-sibling-secret']) expect(JSON.stringify(projection)).not.toContain(privateField)
        })
    }

    for (const type of ['textarea', 'text', 'search', 'url', 'tel'] as const) {
        test(`replaces and natively undoes only the cross-origin ${type} range`, async ({ configureProvider, framePage, extensionId, serviceWorker, server }, info) => {
            await configureProvider({ apiKey: 'sk-ok', language: 'en' })
            const page = await framePage.open(), frame = framePage.frame(page, 'cross')
            await waitForFrameKernelReady(page, frame, extensionId)
            const selector = type === 'textarea' ? '#field' : '#text-input'
            if (type !== 'textarea') await frame.locator(selector).evaluate((field, type) => { (field as HTMLInputElement).type = type }, type)
            await frame.locator(selector).evaluate(field => {
                const eventTypes: string[] = []
                field.addEventListener('input', event => eventTypes.push((event as InputEvent).inputType))
                Object.assign(field, { eventTypes })
            })
            const diagnostic = type === 'search' || type === 'textarea'
            await withPreparationDiagnostics({ enabled: diagnostic, page, target: frame, selector, testInfo: info, case: type === 'textarea' ? 'control-textarea' : 'control-search', origin: 'natural',
                expectedText: 'hello world', presentation: { language: 'en', theme: 'system' }, requests: () => server.requests, identity: frame => nativeFrameTarget(serviceWorker, page, frame) }, async marker => {
                await selectFrameControl(page, frame, selector, 7, 11, marker)
                marker?.mark('card-open-start'); await openFrameCard(frame); marker?.mark('card-open-complete')
                await expect.poll(() => server.requests.length).toBe(1)
                marker?.mark('action-change-start'); await chooseQuickAction(frameCard(frame), 'polish'); marker?.mark('action-change-complete')
                await completed(frame); marker?.mark('completed-confirmed')
                const prompt = rawPrompt(server.requests.at(-1)?.body)
                expect(prompt).toContain('hello world')
                expect(prompt).not.toContain('Before hello world after')
                marker?.mark('writeback-start'); await frameCard(frame).getByRole('button', { name: 'Write at cursor', exact: true }).click()
                await expect(frame.locator(selector)).toHaveValue(`Before ${RESULT} after`); marker?.mark('writeback-complete')
                await expect(frameCard(frame)).toHaveCount(0)
                marker?.mark('undo-start'); await page.keyboard.press('Control+z')
                await expect(frame.locator(selector)).toHaveValue(FRAME_CONTROL_VALUE); marker?.mark('undo-complete')
                expect(await frame.locator(selector).evaluate(field => (field as unknown as { eventTypes: string[] }).eventTypes)).toEqual(['insertText', 'historyUndo'])
                await expect(page.locator('#field')).toHaveValue(FRAME_CONTROL_VALUE)
                await expect(framePage.frame(page, 'same').locator(selector)).toHaveValue(FRAME_CONTROL_VALUE)
                expect(server.requests).toHaveLength(2); marker?.mark('second-request-confirmed'); marker?.mark('invariants-confirmed')
            })
            if (diagnostic) {
                const report = readPreparationReport(info)
                expect(report.outcome.status).toBe('passed'); expect(report.toolErrors).toEqual([]); expect(report.documents.map(owner => owner.status)).toEqual(['collected', 'collected'])
                expect(report.documents.every(owner => owner.nativeIdentity.status === 'readable')).toBe(true)
                expect(report.documents[1]?.observation?.timeline.events.some(event => event.control?.start === 7 && event.control.end === 18)).toBe(true)
                expect(report.stages.events.some(event => event.phase === 'control-click-start')).toBe(true); expect(report.requests.final.total).toBe(2)
            } else expect(info.attachments.filter(attachment => attachment.name.startsWith('native-preparation-'))).toHaveLength(0)
        })
    }
})

test.describe('focused command and precise menu handler wiring', () => {
    for (const name of ['same', 'nested', 'srcdoc'] as const) {
        test('the command handler opens only the focused ' + name + ' document', async ({ configureProvider, framePage, extensionId, serviceWorker, server }) => {
            await configureProvider({ apiKey: 'sk-ok', language: 'en' })
            const page = await framePage.open(), frame = framePage.frame(page, name)
            await waitForFrameKernelReady(page, frame, extensionId)
            await selectFrameText(page, page.mainFrame())
            await selectFrameText(page, frame)
            const target = await nativeFrameTarget(serviceWorker, page, frame)
            await command(serviceWorker, target.tabId)
            await completed(frame)
            for (const other of page.frames().filter(candidate => candidate !== frame)) await expect(frameCard(other)).toHaveCount(0)
            expect(server.requests).toHaveLength(1)
            await frameCard(frame).getByRole('button', { name: 'Copy', exact: true }).focus()
            await command(serviceWorker, target.tabId)
            expect(server.requests).toHaveLength(1)
        })
    }
    test('a focused leaf with no selection does not use another document old selection', async ({ configureProvider, framePage, extensionId, serviceWorker, server }) => {
        await configureProvider({ apiKey: 'sk-ok', language: 'en' })
        const page = await framePage.open(), cross = framePage.frame(page, 'cross'), same = framePage.frame(page, 'same')
        await waitForFrameKernelReady(page, cross, extensionId)
        await selectFrameText(page, page.mainFrame())
        await selectFrameText(page, cross)
        await same.locator('#text').click()
        await command(serviceWorker, (await nativeFrameTarget(serviceWorker, page, cross)).tabId)
        for (const frame of page.frames()) await expect(frameCard(frame)).toHaveCount(0)
        expect(server.requests).toHaveLength(0)
    })
    for (const name of ['cross', 'srcdoc'] as const) {
        test('the menu handler preserves the exact multiline ' + name + ' selection and performs no translation', async ({ configureProvider, framePage, extensionId, serviceWorker, server }) => {
            await configureProvider({ apiKey: 'sk-ok', language: 'en' })
            const page = await framePage.open(), frame = framePage.frame(page, name), panel = await workspace(page, extensionId)
            await page.bringToFront()
            await waitForFrameKernelReady(page, frame, extensionId)
            const text = await selectFrameText(page, frame)
            await menu(serviceWorker, await nativeFrameTarget(serviceWorker, page, frame), text.replace(/\s+/g, ' '), frame.url())
            await expect(panel.getByRole('textbox', { name: 'Original', exact: true })).toHaveValue(text)
            await expect(panel.locator('main')).toHaveAttribute('data-status', 'idle')
            expect(server.requests).toHaveLength(0)
        })
    }
    test('a menu with a different frame URL uses only the native event fallback', async ({ configureProvider, framePage, extensionId, serviceWorker, server }) => {
        await configureProvider({ apiKey: 'sk-ok', language: 'en' })
        const page = await framePage.open(), frame = framePage.frame(page, 'cross'), panel = await workspace(page, extensionId)
        await page.bringToFront()
        await waitForFrameKernelReady(page, frame, extensionId)
        const text = await selectFrameText(page, frame), fallback = text.replace(/\s+/g, ' ')
        await menu(serviceWorker, await nativeFrameTarget(serviceWorker, page, frame), fallback, framePage.crossOrigin + '/replaced')
        await expect(panel.getByRole('textbox', { name: 'Original', exact: true })).toHaveValue(fallback)
        expect(server.requests).toHaveLength(0)
    })
})

test.describe('ancestor policy and narrow inherited capabilities', () => {
    test('an excluded parent disables a cross-origin child even when that child is allowed', async ({ configureProvider, framePage, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-ok', language: 'en' })
        const page = await framePage.open(), frame = framePage.frame(page, 'cross'), settings = await options(page, extensionId)
        await addRule(settings, '127.0.0.1/frames')
        await addRule(settings, 'localhost', true)
        await save(settings)
        await expect.poll(async () => (await policy(page, frame, extensionId)).enabled).toBe(false)
        await page.bringToFront()
        await selectFrameText(page, frame)
        await expect(frameTrigger(frame)).toHaveCount(0)
        expect(server.requests).toHaveLength(0)
    })
    test('include mode requires the full chain and resumes only after the missing child is allowed', async ({ configureProvider, framePage, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-ok', language: 'en' })
        const page = await framePage.open(), frame = framePage.frame(page, 'cross'), settings = await options(page, extensionId)
        await addRule(settings, '127.0.0.1', true)
        await chooseSettingsRadio(settings, 'Selection translation mode', 'include')
        await save(settings)
        await expect.poll(async () => (await policy(page, frame, extensionId)).enabled).toBe(false)
        await addRule(settings, 'localhost', true)
        await save(settings)
        await expect.poll(async () => (await policy(page, frame, extensionId)).enabled).toBe(true)
        await page.bringToFront()
        await selectFrameText(page, frame)
        await openFrameCard(frame)
        await completed(frame)
        expect(server.requests).toHaveLength(1)
    })
    test('Save pause reaches every live frame and resume does not replay their old selections', async ({ configureProvider, framePage, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-ok', language: 'en', quickCard: { startPinned: true } })
        const page = await framePage.open(), same = framePage.frame(page, 'same'), cross = framePage.frame(page, 'cross')
        for (const frame of [same, cross]) { await waitForFrameKernelReady(page, frame, extensionId); await selectFrameText(page, frame); await openFrameCard(frame); await completed(frame) }
        const settings = await options(page, extensionId)
        await settings.getByRole('checkbox', { name: 'Pause selection translation everywhere', exact: true }).check()
        await save(settings)
        for (const frame of [same, cross]) await expect(frameCard(frame)).toHaveCount(0)
        await settings.getByRole('checkbox', { name: 'Pause selection translation everywhere', exact: true }).uncheck()
        await save(settings)
        await expect.poll(async () => (await policy(page, cross, extensionId)).enabled).toBe(true)
        await waitForFramePolicy(page, cross, extensionId, true)
        expect(server.requests).toHaveLength(2)
        await page.bringToFront()
        await selectFrameText(page, cross)
        await openFrameCard(cross)
        await completed(cross)
        expect(server.requests).toHaveLength(2)
    })
    test('nearest defined fields override ancestors while unset language and action inherit', async ({ configureProvider, framePage, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-ok', language: 'en' })
        const page = await framePage.open(), settings = await options(page, extensionId)
        const parent = await preference(settings, '127.0.0.1/frames')
        await choosePageSelect(parent.getByRole('combobox', { name: 'Source language', exact: true }), 'en')
        await choosePageSelect(parent.getByRole('combobox', { name: 'Target language', exact: true }), 'ja')
        await choosePageSelect(parent.getByRole('combobox', { name: 'Default action', exact: true }), 'polish')
        await choosePageSelect(parent.getByRole('combobox', { name: 'Selections inside text fields', exact: true }), 'false')
        await choosePageSelect(parent.getByRole('combobox', { name: 'Translate on selection', exact: true }), 'true')
        await choosePageSelect(parent.getByRole('combobox', { name: 'Card theme', exact: true }), 'dark')
        const child = await preference(settings, 'localhost/cross')
        await choosePageSelect(child.getByRole('combobox', { name: 'Source language', exact: true }), 'auto')
        await choosePageSelect(child.getByRole('combobox', { name: 'Selections inside text fields', exact: true }), 'true')
        await choosePageSelect(child.getByRole('combobox', { name: 'Translate on selection', exact: true }), 'false')
        await choosePageSelect(child.getByRole('combobox', { name: 'Card theme', exact: true }), 'system')
        await save(settings)
        const frame = framePage.frame(page, 'cross'), inherited = framePage.frame(page, 'srcdoc')
        await expect.poll(() => policy(page, frame, extensionId)).toMatchObject({ enabled: true, inputControls: true, autoOpen: false, theme: 'system' })
        await expect.poll(() => policy(page, inherited, extensionId)).toMatchObject({ inputControls: false, autoOpen: true, theme: 'dark' })
        const response = await sendFrameRequest(page, frame, extensionId, { version: 1, type: 'settings.projection.get' }) as { payload: { translation: unknown; pageAction: { id: string } } }
        expect(response.payload.translation).toEqual({ sourceLanguage: 'auto', targetLanguage: 'ja', autoTargets: { first: 'zh-Hans', second: 'en' } })
        expect(response.payload.pageAction.id).toBe('polish')
        await page.bringToFront()
        await selectFrameControl(page, frame)
        await openFrameCard(frame)
        await completed(frame)
        await expect(frameCard(frame)).toContainText('Polish')
        expect(server.requests).toHaveLength(1)
        expect(rawPrompt(server.requests[0]?.body)).toContain('hello world')
    })
    for (const name of ['blank', 'srcdoc'] as const) {
        test('the real ' + name + ' sender keeps only content permissions', async ({ configureProvider, framePage, extensionId, server }) => {
            await configureProvider({ apiKey: 'sk-ok', language: 'en' })
            const page = await framePage.open(), frame = framePage.frame(page, name)
            await waitForFrameKernelReady(page, frame, extensionId)
            for (const type of ['management.settings.get', 'history.list', 'vocabulary.list', 'backup.export.start', 'provider-models.discover']) {
                const response = await sendFrameRequest(page, frame, extensionId, { version: 1, type, payload: { limit: 100 } })
                expect(response).toBeUndefined()
            }
            expect(server.requests).toHaveLength(0)
            await selectFrameText(page, frame)
            await openFrameCard(frame)
            await completed(frame)
            expect(server.requests).toHaveLength(1)
        })
    }
    for (const name of ['opaque-http', 'opaque-srcdoc'] as const) {
        test('an ' + name + ' document creates no active selection UI or Provider request', async ({ configureProvider, framePage, server }) => {
            await configureProvider({ apiKey: 'sk-ok', autoOpen: true })
            const page = await framePage.open()
            const owner = page.locator(name === 'opaque-http' ? '#opaque' : '#opaque-srcdoc')
            await owner.scrollIntoViewIfNeeded()
            const element = await owner.elementHandle()
            const frame = await element?.contentFrame()
            if (!frame) throw new Error('No opaque fixture document')
            await frame.locator('#text').waitFor()
            expect(await frame.evaluate(() => window.origin)).toBe('null')
            await selectFrameText(page, frame)
            await expect(frameTrigger(frame)).toHaveCount(0)
            await expect(frameCard(frame)).toHaveCount(0)
            expect(server.requests).toHaveLength(0)
        })
    }
})

test.describe('frame lifecycle and local geometry', () => {
    for (const destination of ['sibling', 'other-tab'] as const) {
        test('blur to ' + destination + ' cancels the pending automatic translation', async ({ configureProvider, framePage, extensionId, server }) => {
            await configureProvider({ apiKey: 'sk-ok', language: 'en', autoOpen: true })
            const page = await framePage.open(), frame = framePage.frame(page, 'cross')
            await waitForFrameKernelReady(page, frame, extensionId)
            const other = destination === 'other-tab' ? await page.context().newPage() : undefined
            await page.bringToFront()
            const clock = await timerClock(page, extensionId, { frame, delays: [AUTO_OPEN_SETTLE_MS, AUTO_OPEN_DOUBLE_CLICK_SETTLE_MS] })
            await selectFrameText(page, frame)
            await expect.poll(async () => (await clock.pending()).some(task => task.remaining === AUTO_OPEN_SETTLE_MS)).toBe(true)
            await clock.runFor(AUTO_OPEN_SETTLE_MS - 1)
            if (other) await other.bringToFront()
            else await framePage.frame(page, 'same').locator('body').click({ position: { x: 5, y: 5 } })
            await clock.runFor(650)
            await expect(frameCard(frame)).toHaveCount(0)
            expect(server.requests).toHaveLength(0)
            await clock.dispose()
        })
    }
    for (const pinned of [false, true]) {
        test('ancestor SPA refresh ' + (pinned ? 'preserves a pinned result and revokes writeback' : 'closes an unpinned card') + ' without replay', async ({ configureProvider, framePage, extensionId, server }) => {
            await configureProvider({ apiKey: 'sk-ok', language: 'en', quickCard: { startPinned: pinned }, excludedSites: ['127.0.0.1/frames/blocked'] })
            const page = await framePage.open(), frame = framePage.frame(page, 'cross')
            await waitForFrameKernelReady(page, frame, extensionId)
            await selectFrameControl(page, frame)
            await openFrameCard(frame)
            await completed(frame)
            await clickPageControl(page, '#spa')
            await expect.poll(async () => (await policy(page, frame, extensionId)).enabled).toBe(false)
            if (pinned) {
                await expect(frameCard(frame).locator('.ai-card__text')).toHaveText(RESULT)
                await expect(frameCard(frame).getByRole('button', { name: 'Write at cursor', exact: true })).toHaveCount(0)
            } else await expect(frameCard(frame)).toHaveCount(0)
            expect(server.requests).toHaveLength(1)
            await page.goBack()
            await expect.poll(async () => (await policy(page, frame, extensionId)).enabled).toBe(true)
            await expect(frame.locator('#field')).toHaveValue(FRAME_CONTROL_VALUE)
            if (pinned) await expect(frameCard(frame).getByRole('button', { name: 'Write at cursor', exact: true })).toHaveCount(0)
            expect(server.requests).toHaveLength(1)
            if (pinned) await frameCard(frame).locator('.ai-card__header').getByRole('button', { name: 'Close', exact: true }).click()
            await selectFrameControl(page, frame)
            await openFrameCard(frame)
            await completed(frame)
            expect(server.requests).toHaveLength(1)
        })
    }
    test('an ancestor query-only navigation retires a pinned capability but keeps the current result', async ({ configureProvider, framePage, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-ok', language: 'en', quickCard: { startPinned: true } })
        const page = await framePage.open(), frame = framePage.frame(page, 'cross')
        await waitForFrameKernelReady(page, frame, extensionId)
        await selectFrameControl(page, frame)
        await openFrameCard(frame)
        await completed(frame)
        await chooseQuickAction(frameCard(frame), 'polish')
        await completed(frame)
        await expect(frameCard(frame).getByRole('button', { name: 'Write at cursor', exact: true })).toBeEnabled()
        await clickPageControl(page, '#query')
        await expect(frameCard(frame).getByRole('button', { name: 'Write at cursor', exact: true })).toHaveCount(0)
        await expect(frameCard(frame).locator('.ai-card__text')).toHaveText(RESULT)
        await expect(frame.locator('#field')).toHaveValue(FRAME_CONTROL_VALUE)
        expect(server.requests).toHaveLength(2)
    })
    test('detaching a streaming document aborts it and reinsertion uses a fresh native document', async ({ configureProvider, framePage, extensionId, serviceWorker, server }) => {
        await configureProvider({ apiKey: 'sk-ok', language: 'en' })
        const page = await framePage.open()
        await clickPageControl(page, '#add')
        await expect.poll(() => !!page.frame({ name: 'frame-dynamic' })).toBe(true)
        const frame = framePage.frame(page, 'dynamic')
        await frame.waitForURL(framePage.origin + '/dynamic')
        await waitForFrameKernelReady(page, frame, extensionId)
        const before = await nativeFrameTarget(serviceWorker, page, frame)
        server.holdNextStream()
        await selectFrameText(page, frame)
        await openFrameCard(frame)
        await expect(frameCard(frame).locator('.ai-card__text')).toHaveText('敏捷')
        expect(server.requests[0]?.completed).toBe(false)
        await clickPageControl(page, '#remove')
        await expect(page.locator('#dynamic')).toHaveCount(0)
        await expect.poll(() => server.requests[0]?.aborted).toBe(true)
        await clickPageControl(page, '#add')
        await expect.poll(() => !!page.frame({ name: 'frame-dynamic' })).toBe(true)
        const replacement = framePage.frame(page, 'dynamic')
        await replacement.waitForURL(framePage.origin + '/dynamic')
        await waitForFrameKernelReady(page, replacement, extensionId)
        expect((await nativeFrameTarget(serviceWorker, page, replacement)).documentId).not.toBe(before.documentId)
        await expect(frameCard(replacement)).toHaveCount(0)
        expect(server.requests).toHaveLength(1)
        server.holdNextStream()
        await selectFrameText(page, replacement)
        await openFrameCard(replacement)
        await expect.poll(() => server.requests.length).toBe(2)
        await frameCard(replacement).getByRole('button', { name: 'Stop', exact: true }).click()
        await expect.poll(() => server.requests[1]?.aborted).toBe(true)
    })
    test('a src change on the same iframe cannot retain the old card or native document', async ({ configureProvider, framePage, extensionId, serviceWorker, server }) => {
        await configureProvider({ apiKey: 'sk-ok', language: 'en' })
        const page = await framePage.open()
        await clickPageControl(page, '#add')
        await expect.poll(() => !!page.frame({ name: 'frame-dynamic' })).toBe(true)
        const frame = framePage.frame(page, 'dynamic')
        await frame.waitForURL(framePage.origin + '/dynamic')
        await waitForFrameKernelReady(page, frame, extensionId)
        const before = await nativeFrameTarget(serviceWorker, page, frame)
        await selectFrameText(page, frame); await openFrameCard(frame); await completed(frame)
        await clickPageControl(page, '#navigate')
        await expect(page.locator('#dynamic')).toHaveAttribute('src', framePage.origin + '/replacement')
        await frame.waitForURL(framePage.origin + '/replacement')
        await waitForFrameKernelReady(page, frame, extensionId)
        const after = await nativeFrameTarget(serviceWorker, page, frame)
        expect(after.frameId).toBe(before.frameId)
        expect(after.documentId).not.toBe(before.documentId)
        await expect(frameCard(frame)).toHaveCount(0)
        await selectFrameText(page, frame); await openFrameCard(frame); await completed(frame)
        expect(server.requests).toHaveLength(2)
        expect(rawPrompt(server.requests[1]?.body)).toContain('Replacement selected text')
    })
    test('a blank frame offers translation for its new content each time its page rewrites it, also under a pinned card', async ({ configureProvider, framePage, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-ok', language: 'en', quickCard: { startPinned: true } })
        const page = await framePage.open()
        await page.evaluate(() => {
            const frame = document.createElement('iframe'); frame.name = 'frame-rewritten'; frame.width = '480'; frame.height = '200'
            document.body.prepend(frame)
        })
        const frame = framePage.frame(page, 'rewritten')
        // One connection for all waits: Playwright does not learn the address that the frame has after the first rewrite.
        await withKernelWorld(page, frame, extensionId, async (inspector, contextId) => {
            await expectKernelReady(inspector, contextId)
            expect(await frame.evaluate(() => location.href)).toBe('about:blank')
            // The first rewrite changes the address of the frame, the later ones change nothing but the content.
            for (const [index, word] of ['First', 'Second', 'Third'].entries()) {
                await page.evaluate(`{
                    const content = document.querySelector('iframe[name=frame-rewritten]').contentDocument
                    content.open(); content.write('<p id="text">${word} words</p>'); content.close()
                }`)
                await expect(frameCard(frame)).toHaveCount(0)
                await expectKernelReady(inspector, contextId)
                await frame.locator('#text').dblclick({ position: { x: 12, y: 8 } })
                await openFrameCard(frame); await completed(frame)
                expect(server.requests).toHaveLength(index + 1); expect(rawPrompt(server.requests[index]?.body)).toContain(word)
                await expect(frameCard(frame).locator('.ai-card__pin')).toHaveAttribute('aria-pressed', 'true')
            }
        })
    })

    test('Worker restart recomputes current iframe identity and never replays the completed task', async ({ configureProvider, framePage, extensionId, serviceWorker, server }) => {
        await configureProvider({ apiKey: 'sk-ok', language: 'en' })
        const page = await framePage.open(), frame = framePage.frame(page, 'cross')
        await waitForFrameKernelReady(page, frame, extensionId)
        await selectFrameText(page, frame); await openFrameCard(frame); await completed(frame)
        await stopExtensionWorker(page.context(), serviceWorker, page)
        await expectFreshWorker(page.context(), serviceWorker)
        await expect(frameCard(frame).locator('.ai-card__text')).toHaveText(RESULT)
        expect(server.requests).toHaveLength(1)
        await retryTranslation(frameCard(frame))
        await expect.poll(() => server.requests.length).toBe(2)
        await completed(frame)
        expect(server.requests).toHaveLength(2)
    })
    for (const variant of [
        { width: 240, height: 160, language: 'en', theme: 'light', layout: 'standard', fontSize: 'default', density: 'comfortable' },
        { width: 320, height: 240, language: 'en', theme: 'dark', layout: 'compact', fontSize: 'large', density: 'compact' },
        { width: 320, height: 240, language: 'zh-CN', theme: 'light', layout: 'standard', fontSize: 'large', density: 'comfortable' },
        { width: 640, height: 480, language: 'zh-CN', theme: 'dark', layout: 'compact', fontSize: 'default', density: 'compact' },
    ] as const) {
        test('local card remains reachable at ' + String(variant.width) + 'x' + String(variant.height) + ' ' + variant.language + '/' + variant.theme, async ({ configureProvider, framePage, extensionId, server }) => {
            await configureProvider({ apiKey: 'sk-ok', ...variant, quickCard: { layout: variant.layout } })
            const page = await framePage.open(), frame = framePage.frame(page, 'same')
            await page.locator('#same').evaluate((element, size) => { const iframe = element as HTMLIFrameElement; iframe.width = String(size.width); iframe.height = String(size.height) }, variant)
            await waitForFrameKernelReady(page, frame, extensionId)
            await selectFrameText(page, frame); await openFrameCard(frame); await completed(frame)
            const geometry = await frameCard(frame).evaluate(element => {
                const box = element.getBoundingClientRect()
                return { x: box.x, y: box.y, right: box.right, bottom: box.bottom, width: window.innerWidth, height: window.innerHeight, clientWidth: element.clientWidth, scrollWidth: element.scrollWidth }
            })
            expect(geometry.x).toBeGreaterThanOrEqual(0); expect(geometry.y).toBeGreaterThanOrEqual(0)
            expect(geometry.right).toBeLessThanOrEqual(geometry.width)
            expect(geometry.bottom).toBeLessThanOrEqual(geometry.height)
            expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.clientWidth + 1)
            const close = frameCard(frame).locator('.ai-card__header').getByRole('button', { name: variant.language === 'en' ? 'Close' : '关闭', exact: true })
            await close.focus(); await page.keyboard.press('Enter')
            await expect(frameCard(frame)).toHaveCount(0)
            expect(server.requests).toHaveLength(1)
        })
    }
    test('keyboard movement saves one global anchor without changing Settings and clamps it in another viewport', async ({ configureProvider, framePage, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-ok', language: 'en', quickCard: { placement: 'remembered' } })
        const page = await framePage.open(), same = framePage.frame(page, 'same'), cross = framePage.frame(page, 'cross'), settings = await options(page, extensionId)
        const before = await settings.evaluate(async () => (await chrome.storage.local.get('settings')).settings as Settings)
        await page.bringToFront()
        await waitForFrameKernelReady(page, cross, extensionId)
        await selectFrameText(page, cross); await openFrameCard(cross); await completed(cross)
        await frameCard(cross).locator('.ai-card__handle').focus()
        for (let i = 0; i < 8; i++) await page.keyboard.press('ArrowRight')
        await expect.poll(async () => (await sendFrameRequest(page, same, extensionId, { version: 1, type: 'site-policy.get' }) as { payload: { card: { position?: unknown } } }).payload.card.position).toBeDefined()
        expect(await settings.evaluate(async () => (await chrome.storage.local.get('settings')).settings as Settings)).toEqual(before)
        await page.locator('#same').evaluate(element => { (element as HTMLIFrameElement).width = '320'; (element as HTMLIFrameElement).height = '240' })
        await selectFrameText(page, same); await openFrameCard(same); await completed(same)
        const box = await frameCard(same).evaluate(element => { const rect = element.getBoundingClientRect(); return { x: rect.x, y: rect.y, right: rect.right, bottom: rect.bottom } })
        expect(box.x).toBeGreaterThanOrEqual(0); expect(box.y).toBeGreaterThanOrEqual(0)
        expect(box.right).toBeLessThanOrEqual(320); expect(box.bottom).toBeLessThanOrEqual(240)
        expect(server.requests).toHaveLength(2)
    })
})
