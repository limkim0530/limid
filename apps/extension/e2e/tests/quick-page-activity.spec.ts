import { lookupPreferences } from '../fixtures/automatic-contextual-lookup'
import { randomUUID } from 'node:crypto'
import type { Page, TestInfo, Worker } from '@playwright/test'
import { chooseQuickAction, card, expect, resizeViewport, selectElementText, test, trigger } from '../fixtures/extension'
import { nativeQuickWindowAction } from '../fixtures/native-quick-window'
import { recordContentSpeech } from '../fixtures/inline-speech'
import { ordinaryControlSettings, openPageContextGroup, pageContextSend, pageContextText, pageContextView, selectPageContextWord } from '../fixtures/page-context-lookup'
import { nativeFrameTarget } from '../fixtures/frame-context'
import { readPreparationReport, withPreparationDiagnostics } from '../fixtures/native-preparation-diagnostics'
import type { PreparationMarker } from '../fixtures/native-preparation-diagnostics-types'
import { timerClock } from '../fixtures/timer-clock'

interface Observation {
    documentId: string
    events: { type: string; trusted: boolean; visibility: string; focused: boolean }[]
    sameDocument: boolean
    visibility: string
    focused: boolean
    ui?: { sameCard: boolean; sameBody: boolean; sameText: boolean; layout: string | null; pin: string | null; text: string; scrollTop: number }
}
async function observe(page: Page): Promise<void> {
    await page.evaluate(id => {
        const state = { id, document, events: [] as Observation['events'], card: null as Element | null, body: null as HTMLElement | null, text: null as Element | null }
        for (const type of ['blur', 'focus', 'visibilitychange', 'pagehide', 'resize', 'pointerdown', 'pointerup']) (type === 'visibilitychange' || type.startsWith('pointer') ? document : window).addEventListener(type, event => {
            if (state.events.length >= 64) throw new Error('Native activity event budget exceeded')
            state.events.push({ type, trusted: event.isTrusted, visibility: document.visibilityState, focused: document.hasFocus() })
        })
        Object.assign(globalThis, { __limidE2EActivity: state })
    }, randomUUID())
}
async function mark(page: Page): Promise<void> {
    await page.evaluate(() => {
        const state = (globalThis as unknown as { __limidE2EActivity: { card: Element | null; body: HTMLElement | null; text: Element | null } }).__limidE2EActivity
        state.card = document.querySelector('limid-quick-ui')?.shadowRoot?.querySelector('.ai-card') ?? null
        state.body = state.card?.querySelector('.ai-card__body') ?? null
        state.text = state.card?.querySelector('.ai-card__text') ?? null
    })
}
async function take(page: Page): Promise<Observation> {
    return page.evaluate(() => {
        const state = (globalThis as unknown as { __limidE2EActivity: { id: string; document: Document; events: Observation['events']; card: Element | null; body: HTMLElement | null; text: Element | null } }).__limidE2EActivity
        const current = document.querySelector('limid-quick-ui')?.shadowRoot?.querySelector('.ai-card')
        return { documentId: state.id, events: state.events, sameDocument: state.document === document, visibility: document.visibilityState, focused: document.hasFocus(),
            ...(current ? { ui: { sameCard: state.card === current, sameBody: state.body === current.querySelector('.ai-card__body'), sameText: state.text === current.querySelector('.ai-card__text'),
                layout: current.getAttribute('data-layout'), pin: current.querySelector('.ai-card__pin')?.getAttribute('aria-pressed') ?? null, text: current.querySelector('.ai-card__text')?.textContent ?? '', scrollTop: current.querySelector('.ai-card__reading')?.scrollTop ?? 0 } } : {}) }
    })
}
async function active(page: Page): Promise<void> {
    await page.bringToFront()
    await expect.poll(() => page.evaluate(() => document.visibilityState === 'visible' && document.hasFocus())).toBe(true)
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
}
async function nativeData(worker: Worker) {
    return worker.evaluate(async () => {
        const local = await chrome.storage.local.get(null), session = await chrome.storage.session.get(null), permissions = await chrome.permissions.getAll()
        if (!(await indexedDB.databases()).some(database => database.name === 'limid')) return { local, session, permissions, history: [], vocabulary: [], metadata: [], version: null }
        const opening = indexedDB.open('limid', 3); opening.onupgradeneeded = () => opening.transaction?.abort()
        const database = await new Promise<IDBDatabase>((resolve, reject) => { opening.onsuccess = () => resolve(opening.result); opening.onerror = () => reject(opening.error ?? new Error('Could not open the current database')) })
        try {
            const transaction = database.transaction(['history', 'vocabulary'], 'readonly')
            const read = (name: string) => new Promise<unknown[]>((resolve, reject) => { const request = transaction.objectStore(name).getAll(); request.onsuccess = () => resolve(request.result as unknown[]); request.onerror = () => reject(request.error ?? new Error('Could not read current records')) })
            const metadata = ['history', 'vocabulary'].map(name => { const store = transaction.objectStore(name); return { name, keyPath: store.keyPath, indexes: [...store.indexNames].map(name => { const index = store.index(name); return { name, keyPath: index.keyPath, unique: index.unique } }) } })
            const [history, vocabulary] = await Promise.all([read('history'), read('vocabulary')])
            return { local, session, permissions, history, vocabulary, metadata, version: database.version }
        } finally { database.close() }
    })
}
async function report(info: TestInfo, records: unknown[]): Promise<void> { await info.attach('Limid-native-activity', { body: JSON.stringify(records, null, 2), contentType: 'application/json' }) }
async function openControl(page: Page, marker?: PreparationMarker): Promise<void> {
    marker?.mark('bring-to-front-start')
    await active(page)
    marker?.mark('bring-to-front-complete'); marker?.mark('focus-check-start')
    const field = page.locator('#ta'); await field.scrollIntoViewIfNeeded(); await field.focus(); marker?.mark('focus-check-complete'); marker?.mark('keyboard-selection-start'); await page.keyboard.press('Control+Home')
    for (let index = 0; index < 7; index++) await page.keyboard.press('ArrowRight')
    for (let index = 7; index < 18; index++) await page.keyboard.press('Shift+ArrowRight')
    expect(await field.evaluate(node => ({ start: (node as HTMLTextAreaElement).selectionStart, end: (node as HTMLTextAreaElement).selectionEnd }))).toEqual({ start: 7, end: 18 })
    marker?.mark('keyboard-selection-complete'); marker?.mark('card-open-start')
    await expect(trigger(page)).toBeVisible(); await trigger(page).click(); await expect(card(page)).toHaveAttribute('data-status', 'completed')
    marker?.mark('card-open-complete')
}

test.describe('actual Tab and Windows page activity', () => {
    test.use({ nativePageActivity: true })
    test('native Tab and window loss cancel sizing while the same document retains its dimensions', async ({ configureProvider, openFixturePage, context, server }, info) => {
        await configureProvider({ apiKey: 'sk-ok', language: 'en' })
        const page = await openFixturePage('editing'); await resizeViewport(page, { width: 640, height: 480 })
        await page.evaluate(title => { document.title = title }, 'Limid-native-sizing-' + randomUUID()); await active(page); await observe(page); await openControl(page); await mark(page)
        const host = page.locator('limid-quick-ui'), entry = card(page).getByRole('button', { name: 'Resize card', exact: true })
        await expect(entry).toBeEnabled(); await entry.press('Shift+ArrowRight'); await entry.press('Shift+ArrowDown')
        const dimensions = () => host.evaluate(node => { const box = node.getBoundingClientRect(); return { width: box.width, height: box.height } })
        const other = await context.newPage(); await other.goto(server.pageUrl('basic')); await active(page)
        for (const loss of ['tab', ...(process.platform === 'win32' ? ['window'] : [])]) {
            const point = (await entry.boundingBox())!
            await page.mouse.move(point.x + point.width / 2, point.y + point.height / 2); await page.mouse.down()
            await page.mouse.move(point.x + point.width / 2 + 16, point.y + point.height / 2 + 16)
            await expect(host).toHaveAttribute('data-sizing', ''); const saved = await dimensions()
            if (loss === 'tab') { await other.bringToFront(); await expect.poll(() => page.evaluate(() => document.visibilityState === 'hidden' && !document.hasFocus())).toBe(true) }
            else { await nativeQuickWindowAction(context, page, 'Minimize'); await expect.poll(() => page.evaluate(() => document.hasFocus())).toBe(false) }
            await expect(host).not.toHaveAttribute('data-sizing')
            if (loss === 'window') await nativeQuickWindowAction(context, page, 'Restore')
            await active(page); const returned = (await entry.boundingBox())!
            await page.mouse.move(returned.x + returned.width / 2, returned.y + returned.height / 2); await page.mouse.up()
            expect(await dimensions()).toEqual(saved); await expect(card(page).locator('.ai-size-panel')).toBeHidden()
            await entry.press('Enter'); await expect(card(page).locator('.ai-size-panel')).toBeVisible(); await page.keyboard.press('Escape')
        }
        const observation = await take(page)
        expect(observation.sameDocument).toBe(true); expect(observation.ui?.sameCard).toBe(true); expect(observation.ui?.sameBody).toBe(true)
        expect(observation.events.some(event => event.type === 'visibilitychange' && event.visibility === 'hidden' && event.trusted)).toBe(true)
        expect(server.requests).toHaveLength(1); await report(info, [{ observation, dimensions: await dimensions() }])
    })
    test.afterEach(async ({ context, serviceWorker }, info) => {
        if (info.status === info.expectedStatus) return
        const pages = []
        for (const page of context.pages()) {
            if (page.isClosed()) continue
            pages.push({ url: page.url(), state: await page.evaluate(() => {
                const observed = (globalThis as unknown as { __limidE2EActivity?: { id: string; events: Observation['events'] } }).__limidE2EActivity
                return { visibility: document.visibilityState, focused: document.hasFocus(), selection: document.getSelection()?.toString(), observed: observed ? { id: observed.id, events: observed.events } : null }
            }).catch(String) })
        }
        await report(info, [{ phase: 'failure-before-context-retirement', pages, data: await nativeData(serviceWorker) }])
    })
    test('controlled diagnostics observe trusted Tab loss and return while reading UI, requests and native owner without writes', async ({ configureProvider, openFixturePage, context, server, serviceWorker }, info) => {
        await configureProvider({ apiKey: 'sk-markdown', language: 'en', theme: 'light' })
        const page = await openFixturePage('editing'); await resizeViewport(page, { width: 480, height: 360 }); await page.evaluate(title => { document.title = title }, 'Limid-native-diagnostics-' + randomUUID()); await active(page); await observe(page)
        await withPreparationDiagnostics({ enabled: true, page, selector: '#ta', testInfo: info, case: 'cached-unpinned', origin: 'controlled', nativePageActivity: true, inspectRegisteredWindow: true,
            expectedText: 'hello world', presentation: { language: 'en', theme: 'light' }, requests: () => server.requests, identity: frame => nativeFrameTarget(serviceWorker, page, frame) }, async marker => {
            await openControl(page, marker); marker?.mark('action-change-start'); await chooseQuickAction(card(page), 'polish'); marker?.mark('action-change-complete')
            await expect.poll(() => server.requests.length).toBe(2); marker?.mark('second-request-confirmed'); await expect(card(page)).toHaveAttribute('data-status', 'completed'); marker?.mark('completed-confirmed')
            await expect.poll(async () => (await nativeData(serviceWorker)).history.length).toBe(2)
            const before = await nativeData(serviceWorker), other = await context.newPage(); await other.goto(server.pageUrl('basic')); await active(page)
            marker?.mark('tab-away-start'); await other.bringToFront(); await expect.poll(() => page.evaluate(() => document.visibilityState === 'hidden' && !document.hasFocus())).toBe(true); marker?.mark('tab-away-complete')
            marker?.mark('tab-return-start'); await active(page); marker?.mark('tab-return-complete')
            expect(await nativeData(serviceWorker)).toEqual(before); expect(server.requests).toHaveLength(2); marker?.mark('invariants-confirmed')
        })
        const diagnostic = readPreparationReport(info), observation = diagnostic.documents[0]?.observation
        expect(diagnostic.toolErrors).toEqual([]); expect(diagnostic.focusMode).toMatchObject({ kind: 'native-page-activity', emulated: false }); expect(diagnostic.requests.final.total).toBe(2)
        expect(observation?.timeline.events.some(event => event.type === 'visibilitychange' && event.visibility === 'hidden' && !event.focused && event.trusted)).toBe(true)
        expect(observation?.timeline.events.some(event => event.type === 'focus' && event.focused && event.trusted)).toBe(true)
        expect(observation?.final?.ui).toMatchObject({ status: 'completed', action: 'polish', backDisabled: false, taskIdentity: { status: 'unavailable' } })
        if (process.platform === 'win32') {
            expect(diagnostic.nativeWindow.status).toBe('readable'); expect(diagnostic.nativeWindow.initial?.hwnd).toBe(diagnostic.nativeWindow.final?.hwnd); expect(diagnostic.nativeWindow.initial?.pid).toBe(diagnostic.nativeWindow.final?.pid)
        } else expect(diagnostic.nativeWindow.reason).toBe('unsupported-os')
        const path = info.outputPath('controlled-tab.png'); await page.screenshot({ path }); await info.attach('controlled-tab', { path, contentType: 'image/png' })
    })
    test('keeps the full card inside the visible narrow page beside its native scrollbar without resize writes', async ({ configureProvider, openFixturePage, server, serviceWorker }, info) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const page = await openFixturePage('card'); await active(page); await observe(page)
        await selectElementText(page, 'h1'); await trigger(page).click(); await expect(card(page)).toHaveAttribute('data-status', 'completed')
        await expect.poll(async () => (await nativeData(serviceWorker)).history.length).toBe(1)
        const before = await nativeData(serviceWorker), records = []
        for (const width of [320, 480, 320]) {
            await resizeViewport(page, { width, height: 800 }); await active(page)
            const geometry = await card(page).evaluate(node => {
                const box = node.getBoundingClientRect()
                return { innerWidth, visibleWidth: document.documentElement.clientWidth, scrollHeight: document.documentElement.scrollHeight, left: box.left, right: box.right, width: box.width }
            })
            expect(geometry.scrollHeight).toBeGreaterThan(800)
            expect(geometry.left).toBeGreaterThanOrEqual(7.5)
            expect(geometry.right).toBeLessThanOrEqual(geometry.visibleWidth - 7.5)
            expect(geometry.width).toBeLessThanOrEqual(Math.min(360, geometry.visibleWidth - 16))
            records.push(geometry)
        }
        expect(server.requests).toHaveLength(1); expect(await nativeData(serviceWorker)).toEqual(before)
        await report(info, records)
    })
    for (const layout of ['standard', 'compact'] as const) for (const pinned of [false, true]) {
        test(`${layout} pin=${pinned} keeps its explicit stream on a trusted hidden Tab and records history once`, async ({ configureProvider, openFixturePage, context, server, serviceWorker }, info) => {
            await configureProvider({ apiKey: 'sk-ok', quickCard: { layout, startPinned: pinned, placement: 'selection' } })
            const page = await openFixturePage('card'); await active(page); await observe(page)
            const other = await context.newPage(); await other.goto(server.pageUrl('basic')); await active(page)
            const release = server.holdNextStream()
            try {
                await selectElementText(page, '#para'); await expect(trigger(page)).toBeVisible(); await trigger(page).click()
                await expect(card(page)).toHaveAttribute('data-status', 'streaming'); await expect(card(page).locator('.ai-card__text')).not.toBeEmpty(); await mark(page)
                const before = await take(page), request = server.requests[0]!
                await other.bringToFront(); await expect.poll(async () => (await take(page)).visibility).toBe('hidden')
                const hidden = await take(page); expect(hidden.events.some(event => event.type === 'visibilitychange' && event.visibility === 'hidden' && event.trusted)).toBe(true)
                expect(hidden.sameDocument).toBe(true); expect(hidden.ui?.sameCard).toBe(true); expect(request.aborted).toBe(false)
                release(); await expect.poll(() => request.completed).toBe(true)
                await report(info, [{ phase: 'hidden-http-complete', document: await take(page), data: await nativeData(serviceWorker), worker: serviceWorker.url() }])
                await expect.poll(async () => (await nativeData(serviceWorker)).history.length).toBe(1)
                const completed = await nativeData(serviceWorker)
                await active(page); await expect(card(page)).toHaveAttribute('data-status', 'completed')
                const returned = await take(page)
                expect(returned.documentId).toBe(before.documentId); expect(returned.sameDocument).toBe(true)
                expect(returned.ui).toMatchObject({ sameCard: true, sameBody: true, sameText: true, layout, pin: String(pinned) })
                expect(returned.events.some(event => event.type === 'focus' && event.trusted)).toBe(true); expect(returned.events.some(event => event.type === 'pagehide')).toBe(false)
                expect(server.requests).toHaveLength(1); expect(await nativeData(serviceWorker)).toEqual(completed)
                await report(info, [{ before, hidden, returned, completed, requests: server.requests.map(request => ({ protocol: request.protocol, completed: request.completed, aborted: request.aborted })) }])
            } finally { release() }
        })
    }
    for (const pinned of [false, true]) {
        test(`pin=${pinned} retains the current cached navigation, reading scroll and result across a trusted Tab switch`, async ({ configureProvider, openFixturePage, context, server, serviceWorker }, info) => {
            await configureProvider({ apiKey: 'sk-markdown', quickCard: { layout: 'standard', startPinned: pinned, placement: 'selection' } })
            const page = await openFixturePage('editing'); await resizeViewport(page, { width: 480, height: 360 }); await active(page); await observe(page)
            await withPreparationDiagnostics({ enabled: true, page, selector: '#ta', testInfo: info, case: pinned ? 'cached-pinned' : 'cached-unpinned', origin: 'natural', nativePageActivity: true,
                expectedText: 'hello world', presentation: { language: 'auto', theme: 'system' }, requests: () => server.requests, identity: frame => nativeFrameTarget(serviceWorker, page, frame) }, async marker => {
                await openControl(page, marker); marker?.mark('action-change-start'); await chooseQuickAction(card(page), 'polish'); marker?.mark('action-change-complete'); await expect.poll(() => server.requests.length).toBe(2); marker?.mark('second-request-confirmed'); await expect(card(page)).toHaveAttribute('data-status', 'completed'); marker?.mark('completed-confirmed')
                marker?.mark('back-start'); await card(page).getByRole('button', { name: 'Back', exact: true }).click(); await expect(card(page)).toHaveAttribute('data-status', 'completed'); marker?.mark('back-complete')
                await expect(card(page).locator('.ai-card__lookup textarea')).toBeVisible(); await expect(card(page).getByRole('button', { name: 'Forward', exact: true })).toBeEnabled(); marker?.mark('forward-ready')
                await card(page).locator('.ai-card__reading').evaluate(node => { node.scrollTop = 80 }); marker?.mark('body-scroll-complete')
                const other = await context.newPage(); await other.goto(server.pageUrl('basic')); await active(page); await mark(page)
                const before = await take(page), data = await nativeData(serviceWorker); expect(before.ui!.scrollTop).toBeGreaterThan(0)
                marker?.mark('tab-away-start'); await other.bringToFront(); await expect.poll(async () => (await take(page)).visibility).toBe('hidden'); const hidden = await take(page); marker?.mark('tab-away-complete')
                marker?.mark('tab-return-start'); await active(page); const returned = await take(page); marker?.mark('tab-return-complete')
                expect(returned.ui).toEqual(before.ui); expect(returned.sameDocument).toBe(true)
                await expect(card(page).getByRole('button', { name: 'Forward', exact: true })).toBeEnabled()
                expect(server.requests).toHaveLength(2); expect(await nativeData(serviceWorker)).toEqual(data); marker?.mark('invariants-confirmed')
                await report(info, [{ before, hidden, returned, data }])
            })
            const diagnostic = readPreparationReport(info)
            expect(diagnostic.toolErrors).toEqual([]); expect(diagnostic.documents.map(owner => owner.status)).toEqual(['collected']); expect(diagnostic.documents[0]?.nativeIdentity.status).toBe('readable')
            expect(diagnostic.focusMode.emulated).toBe(false); expect(diagnostic.nativeWindow.reason).toBe('original-title-not-registered'); expect(diagnostic.requests.final.total).toBe(2)
            expect(diagnostic.documents[0]?.observation?.final?.ui.forwardDisabled).toBe(false)
        })
        if (process.platform === 'win32') test(`pin=${pinned} keeps the same Document through a second native Chrome window and physical minimize`, async ({ configureProvider, openFixturePage, context, server, serviceWorker }, info) => {
            const layout = pinned ? 'compact' : 'standard'
            await configureProvider({ apiKey: 'sk-ok', quickCard: { layout, startPinned: pinned, placement: 'selection' } })
            const page = await openFixturePage('card'); await page.evaluate(title => { document.title = title }, 'Limid-native-' + randomUUID()); await active(page); await observe(page)
            const release = server.holdNextStream()
            let popupId: number | undefined
            try {
                await selectElementText(page, '#para'); await expect(trigger(page)).toBeVisible(); await trigger(page).click(); await expect(card(page)).toHaveAttribute('data-status', 'streaming'); await mark(page)
                const before = await take(page), originalWindow = await nativeQuickWindowAction(context, page, 'Inspect')
                const popupUrl = server.pageUrl('basic') + '?test-popup=' + randomUUID()
                const newPage = context.waitForEvent('page')
                const popup = await serviceWorker.evaluate(url => chrome.windows.create({ url, type: 'popup', focused: true, width: 320, height: 240 }), popupUrl)
                popupId = popup?.id
                if (popupId === undefined) throw new Error('The native second window has no identity')
                const second = await newPage
                await second.waitForURL(popupUrl)
                await second.waitForLoadState('load'); await second.evaluate(title => { document.title = title }, 'Limid-native-popup-' + randomUUID()); await active(second)
                const secondWindow = await nativeQuickWindowAction(context, second, 'Inspect')
                expect(secondWindow.pid).toBe(originalWindow.pid); expect(secondWindow.hwnd).not.toBe(originalWindow.hwnd)
                expect((await serviceWorker.evaluate(id => chrome.windows.get(id), popupId)).focused).toBe(true)
                await expect.poll(async () => (await take(page)).focused).toBe(false)
                const switched = await take(page); expect(switched.events.some(event => event.type === 'blur' && event.trusted)).toBe(true); expect(switched.ui?.sameCard).toBe(true)
                release(); await expect.poll(() => server.requests[0]?.completed).toBe(true); await expect.poll(async () => (await nativeData(serviceWorker)).history.length).toBe(1)
                await serviceWorker.evaluate(id => chrome.windows.remove(id), popupId); popupId = undefined; await active(page)
                const minimizedWindow = await nativeQuickWindowAction(context, page, 'Minimize'); await expect.poll(async () => (await take(page)).visibility).toBe('hidden'); const minimized = await take(page)
                const restoredWindow = await nativeQuickWindowAction(context, page, 'Restore'); await active(page); await expect(card(page)).toHaveAttribute('data-status', 'completed'); const returned = await take(page)
                expect(restoredWindow.hwnd).toBe(minimizedWindow.hwnd); expect(restoredWindow.pid).toBe(minimizedWindow.pid)
                expect(returned.documentId).toBe(before.documentId); expect(returned.ui).toMatchObject({ sameCard: true, sameBody: true, sameText: true, layout, pin: String(pinned) })
                expect(returned.events.every(event => event.trusted)).toBe(true); expect(returned.events.some(event => event.type === 'pagehide')).toBe(false); expect(server.requests).toHaveLength(1)
                const data = await nativeData(serviceWorker); await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))); expect(await nativeData(serviceWorker)).toEqual(data)
                await report(info, [{ before, switched, minimized, returned, originalWindow, secondWindow, minimizedWindow, restoredWindow, data }])
            } finally { release(); if (popupId !== undefined) await serviceWorker.evaluate(id => chrome.windows.remove(id), popupId) }
        })
    }
    test('hidden cancels automatic selection and active speech without rebuilding their tickets on return', async ({ configureProvider, openFixturePage, context, extensionId, server }, info) => {
        await configureProvider({ apiKey: 'sk-context' }); await ordinaryControlSettings(context, extensionId)
        const page = await openFixturePage('editing'); await active(page); await observe(page)
        const speech = await recordContentSpeech(context, page, extensionId)
        try {
            await openControl(page); await card(page).getByRole('button', { name: 'Listen', exact: true }).click(); await expect.poll(async () => (await speech.calls()).length).toBe(1)
            const other = await context.newPage(); await other.goto(server.pageUrl('basic')); await expect.poll(async () => (await take(page)).visibility).toBe('hidden'); await expect.poll(async () => (await speech.calls())[0]?.cancelled).toBe(true)
            await active(page); await speech.finish(0); expect(await speech.calls()).toHaveLength(1)
            await lookupPreferences(context).update({ lookupAutomatically: true, readLookupAloud: true })
            const clock = await timerClock(page, extensionId, { delays: [500] })
            const source = card(page).getByRole('textbox', { name: 'Original text (read only)', exact: true }); await source.focus(); await page.keyboard.press('Control+Home')
            for (let index = 0; index < 5; index++) await page.keyboard.press('Shift+ArrowRight')
            await expect(card(page).locator('.ai-card__lookup-automatic [role=status]')).toBeVisible()
            await clock.runFor(499)
            await other.bringToFront(); await expect.poll(async () => (await take(page)).visibility).toBe('hidden')
            await active(page); await clock.runFor(651)
            expect(server.requests).toHaveLength(1); expect(await speech.calls()).toHaveLength(1)
            expect(await lookupPreferences(context).isChecked()).toBe(true)
            await source.focus(); await page.keyboard.press('Control+End'); for (let index = 0; index < 5; index++) await page.keyboard.press('Shift+ArrowLeft')
            await clock.runFor(500)
            await expect.poll(() => server.requests.length).toBe(2); await expect.poll(async () => (await speech.calls()).length).toBe(2)
            await report(info, [{ document: await take(page), requests: server.requests.length, speech: await speech.calls() }])
            await clock.dispose()
        } finally { await speech.dispose() }
    })
    test('hiding cancels the whole page preview; return requires a new view and a second trusted send', async ({ configureProvider, openFixturePage, context, server, serviceWorker }, info) => {
        await configureProvider({ apiKey: 'sk-context' })
        const page = await openFixturePage('page-context'); await active(page); await observe(page); await selectPageContextWord(page, '#first-word'); await openPageContextGroup(page)
        const textNode = await card(page).locator('.ai-card__text').elementHandle(); await pageContextView(page).click(); await expect(card(page).locator('.ai-card__result')).toBeHidden()
        const approved = await pageContextText(page).textContent(); expect(approved).toBeTruthy()
        const other = await context.newPage(); await other.goto(server.pageUrl('basic')); await expect.poll(async () => (await take(page)).visibility).toBe('hidden')
        if (!textNode) throw new Error('The current result node was not mounted')
        await active(page); await expect(card(page).locator('.ai-card__result')).toBeVisible(); expect(await textNode.evaluate(node => node.isConnected)).toBe(true); expect(await pageContextText(page).textContent()).toBe('')
        expect(server.requests).toHaveLength(1); const before = await nativeData(serviceWorker)
        await openPageContextGroup(page); await pageContextView(page).click(); expect(await pageContextText(page).textContent()).toBe(approved); expect(server.requests).toHaveLength(1)
        await pageContextSend(page).click(); await expect(card(page)).toHaveAttribute('data-status', 'completed'); await expect.poll(() => server.requests.length).toBe(2)
        const after = await nativeData(serviceWorker); expect(after.vocabulary).toEqual(before.vocabulary)
        await report(info, [{ document: await take(page), before, after, approved }]); await textNode.dispose()
    })
})
