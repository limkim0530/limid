import type { OutputRenderingFormat, Settings, WorkbenchSession, WorkbenchSnapshot } from '@limid/contracts'
import type { Frame, Page, TestInfo, Worker } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { commonMessages } from '../../src/i18n/messages/common'
import { expect } from '../fixtures/extension'
import { test } from '../fixtures/frame-test'
import { frameCard, nativeFrameTarget, openFrameCard, selectFrameText, waitForFrameKernelReady } from '../fixtures/frame-context'
import { holdFrameHandoffReply, installFrameHandoffControl, type FrameHandoffControl } from '../fixtures/frame-handoff-control'
import { expectQuickOriginal } from '../fixtures/quick-original'
import { workerTimerClock } from '../fixtures/timer-clock'

const RESULT = '敏捷的棕色狐狸跳过了懒狗。'
const openButton = (frame: Frame) => frameCard(frame).getByRole('button', { name: 'Open in side panel', exact: true })
const oldSnapshot: WorkbenchSnapshot = { text: 'Previous task', result: 'Previous raw result', sourceLanguage: 'en', targetLanguage: 'ja', outputRenderingFormat: 'text', status: 'completed' }
const oldSession: WorkbenchSession = { schemaVersion: 2, draft: oldSnapshot, pending: { id: 'previous-pending', createdAt: 1, snapshot: oldSnapshot } }

async function clickPageControl(page: Page, selector: string): Promise<void> {
    const control = page.locator(selector)
    await control.scrollIntoViewIfNeeded()
    await page.evaluate(() => new Promise<void>(resolve => {
        requestAnimationFrame(() => { requestAnimationFrame(() => resolve()) })
    }))
    await control.click()
}

async function session(worker: Worker, windowId: number): Promise<WorkbenchSession | undefined> {
    return worker.evaluate(async windowId => (await chrome.storage.session.get(`workbench.window.${windowId}`))[`workbench.window.${windowId}`] as WorkbenchSession | undefined, windowId)
}
const accepted = (value: WorkbenchSession | undefined) => value?.pending?.snapshot ?? value?.draft
async function seedSession(worker: Worker, windowId: number, value = oldSession): Promise<void> {
    await worker.evaluate(async ({ windowId, value }) => chrome.storage.session.set({ [`workbench.window.${windowId}`]: value }), { windowId, value })
}
async function banks(worker: Worker): Promise<{ history: number; vocabulary: number }> {
    return worker.evaluate(async () => {
        const request = indexedDB.open('limid', 3)
        request.onupgradeneeded = () => request.transaction?.abort()
        const db = await new Promise<IDBDatabase>((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error ?? new Error('Database open failed')) })
        try {
            const tx = db.transaction(['history', 'vocabulary'], 'readonly')
            const done = new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error ?? new Error('Bank read aborted')) })
            const count = (name: string) => new Promise<number>((resolve, reject) => { const query = tx.objectStore(name).count(); query.onsuccess = () => resolve(query.result); query.onerror = () => reject(query.error ?? new Error('Bank count failed')) })
            const [history, vocabulary] = await Promise.all([count('history'), count('vocabulary')])
            await done
            return { history, vocabulary }
        } finally { db.close() }
    })
}
async function capture(control: FrameHandoffControl, testInfo: TestInfo, extra: unknown): Promise<void> {
    const data = { test: testInfo.title, recordedAtUtc: new Date().toISOString(), controlledNativeApis: true, state: await control.state(), extra }
    const folder = resolve('.output/e2e/quick-handoff-reliability')
    mkdirSync(folder, { recursive: true })
    writeFileSync(resolve(folder, testInfo.title.replace(/[^a-zA-Z0-9_-]/g, '_') + '.json'), JSON.stringify(data, null, 2) + '\n')
    await testInfo.attach('native-frame-handoff', { body: JSON.stringify(data, null, 2), contentType: 'application/json' })
}
async function format(worker: Worker, outputRenderingFormat: OutputRenderingFormat): Promise<void> {
    await worker.evaluate(async outputRenderingFormat => {
        const settings = (await chrome.storage.local.get('settings')).settings as Settings
        settings.actions.find(action => action.id === 'translate')!.outputRenderingFormat = outputRenderingFormat
        await chrome.storage.local.set({ settings })
    }, outputRenderingFormat)
}
async function answered(control: FrameHandoffControl, method: 'getAllFrames' | 'getFrame'): Promise<number> {
    const query = async () => (await control.state()).queries.find(query => query.method === method && query.phase === 'answered')
    await expect.poll(async () => (await query())?.id).toBeDefined()
    return (await query())!.id
}

test.describe('trusted Quick handoff', () => {
    for (const layout of ['standard', 'compact'] as const) for (const outputRenderingFormat of ['inherit', 'text', 'markdown'] as const) {
        test(`Quick ${layout}/${outputRenderingFormat} waits however long Chrome takes to answer, without translating again`, async ({ configureProvider, framePage, extensionId, serviceWorker, server }, testInfo) => {
            await configureProvider({ apiKey: 'sk-ok', language: 'en', quickCard: { layout } })
            await format(serviceWorker, outputRenderingFormat)
            const page = await framePage.open(), frame = page.mainFrame()
            const text = await selectFrameText(page, frame)
            await openFrameCard(frame)
            await expect(frameCard(frame)).toHaveAttribute('data-status', 'completed')
            if (layout === 'compact') await frameCard(frame).getByRole('button', { name: 'Show the full card', exact: true }).click()
            const target = await nativeFrameTarget(serviceWorker, page, frame)
            const before = await banks(serviceWorker)
            expect(before).toEqual({ history: 1, vocabulary: 0 })
            const control = await installFrameHandoffControl(serviceWorker, target)
            const clock = await workerTimerClock(serviceWorker)
            try {
                await control.arm('getAllFrames', { gateAfter: true })
                await control.arm('getFrame', { gateAfter: true })
                await openButton(frame).click()
                for (const method of ['getAllFrames', 'getFrame'] as const) {
                    const held = await answered(control, method)
                    await clock.runFor(3_600_000)
                    await expect(frameCard(frame).getByRole('button', { name: 'Opening…', exact: true })).toBeDisabled()
                    await expect(frameCard(frame).getByRole('alert')).toHaveCount(0)
                    await control.release(held)
                }
                await expect(frameCard(frame)).toHaveCount(0)
                await expect.poll(async () => accepted(await session(serviceWorker, target.windowId))?.text).toBe(text)
                expect(accepted(await session(serviceWorker, target.windowId))).toMatchObject({ text, result: RESULT, outputRenderingFormat, actionId: 'translate', providerId: 'e2e', modelId: 'gpt-4o-mini', status: 'completed' })
                expect(await banks(serviceWorker)).toEqual(before)
                expect(server.requests).toHaveLength(1)
                const state = await control.state()
                expect(state.handoffs).toEqual([{ tabId: target.tabId, frameId: target.frameId, documentId: target.documentId }])
                expect(state.queries.map(query => [query.method, query.phase])).toEqual([['getAllFrames', 'returned'], ['getFrame', 'returned']])
                expect(state.writes.filter(write => write.id !== undefined && write.phase === 'stored')).toHaveLength(1)
                await capture(control, testInfo, { target, snapshot: accepted(await session(serviceWorker, target.windowId)), banks: before, providerPosts: server.requests.length, extensionId })
            } finally { await control.restore(); await clock.dispose() }
        })
    }

    for (const scenario of [
        { name: 'snapshot API rejects', method: 'getAllFrames' },
        { name: 'current frame API rejects', method: 'getFrame' },
    ] as const) {
        test(`keeps the result and existing session when ${scenario.name}, then accepts an explicit retry`, async ({ configureProvider, framePage, serviceWorker, server }, testInfo) => {
            await configureProvider({ apiKey: 'sk-ok', language: 'en' })
            const page = await framePage.open(), frame = page.mainFrame()
            const text = await selectFrameText(page, frame)
            await openFrameCard(frame)
            await expect(frameCard(frame)).toHaveAttribute('data-status', 'completed')
            const target = await nativeFrameTarget(serviceWorker, page, frame)
            const baselineSession: WorkbenchSession = { schemaVersion: 2, draft: oldSnapshot }
            await seedSession(serviceWorker, target.windowId, baselineSession)
            const before = await banks(serviceWorker)
            const control = await installFrameHandoffControl(serviceWorker, target)
            try {
                await control.arm(scenario.method, { reject: true })
                await openButton(frame).click()
                await expect(frameCard(frame).getByRole('alert')).toHaveText(commonMessages.en['error.reason.frame-context-unavailable'])
                await expect(frameCard(frame).locator('.ai-card__text')).toHaveText(RESULT)
                await expect(openButton(frame)).toBeEnabled()
                expect(await control.session()).toEqual(baselineSession)
                expect((await control.state()).writes.filter(write => write.id !== undefined)).toEqual([])
                await control.settle()
                await expect(frameCard(frame)).toHaveCount(1)
                expect(await control.session()).toEqual(baselineSession)
                expect(await banks(serviceWorker)).toEqual(before)
                expect(server.requests).toHaveLength(1)
                await capture(control, testInfo, { before: baselineSession, afterLate: await control.session(), banks: before, providerPosts: server.requests.length })
                await control.restore()
                await openButton(frame).click()
                await expect(frameCard(frame)).toHaveCount(0)
                await expect.poll(async () => accepted(await session(serviceWorker, target.windowId))?.text).toBe(text)
                expect(server.requests).toHaveLength(1)
                expect(await banks(serviceWorker)).toEqual(before)
            } finally { await control.restore() }
        })
    }

    for (const navigation of ['navigate source', 'detach source', 'replace ancestor'] as const) {
        test(`does not write an old document when waiting before native getFrame: ${navigation}`, async ({ configureProvider, framePage, extensionId, serviceWorker, server }, testInfo) => {
            await configureProvider({ apiKey: 'sk-ok', language: 'en' })
            const page = await framePage.open()
            if (navigation !== 'replace ancestor') await page.getByRole('button', { name: 'Add dynamic', exact: true }).click()
            await expect.poll(() => page.frame({ name: navigation === 'replace ancestor' ? 'frame-nested' : 'frame-dynamic' }) !== null).toBe(true)
            const frame = framePage.frame(page, navigation === 'replace ancestor' ? 'nested' : 'dynamic')
            await waitForFrameKernelReady(page, frame, extensionId)
            await selectFrameText(page, frame)
            await openFrameCard(frame)
            await expect(frameCard(frame)).toHaveAttribute('data-status', 'completed')
            const target = await nativeFrameTarget(serviceWorker, page, frame)
            await seedSession(serviceWorker, target.windowId)
            const otherWindow = await serviceWorker.evaluate(async value => {
                const window = await chrome.windows.create({ type: 'normal', focused: false })
                if (window?.id === undefined) throw new Error('No second native window')
                await chrome.storage.session.set({ [`workbench.window.${window.id}`]: value })
                return window.id
            }, oldSession)
            await page.bringToFront()
            const before = await banks(serviceWorker)
            const control = await installFrameHandoffControl(serviceWorker, target)
            try {
                await control.arm('getFrame', { gateBefore: true })
                await openButton(frame).click()
                await expect.poll(async () => (await control.state()).pending.length).toBe(1)
                const held = (await control.state()).queries[0]!
                expect(held.nativeStartedAt).toBeUndefined()
                if (navigation === 'replace ancestor') {
                    await page.locator('#cross').evaluate((element, url) => { (element as HTMLIFrameElement).src = url }, framePage.crossOrigin + '/replacement')
                    await expect.poll(() => frame.isDetached()).toBe(true)
                } else {
                    await clickPageControl(page, navigation === 'navigate source' ? '#navigate' : '#remove')
                    if (navigation === 'navigate source') await expect.poll(() => frame.url()).toBe(framePage.origin + '/replacement')
                    else await expect.poll(() => frame.isDetached()).toBe(true)
                }
                await control.release(held.id)
                await control.settle()
                expect((await control.state()).queries[0]?.nativeStartedAt).toBeDefined()
                expect((await control.state()).writes.filter(write => write.id !== oldSession.pending?.id)).toEqual([])
                expect(await control.session()).toEqual(oldSession)
                expect(await session(serviceWorker, otherWindow)).toEqual(oldSession)
                expect(await banks(serviceWorker)).toEqual(before)
                expect(server.requests).toHaveLength(1)
                await capture(control, testInfo, { target, otherWindow, session: await control.session(), otherSession: await session(serviceWorker, otherWindow), providerPosts: server.requests.length })
            } finally { await control.restore() }
        })
    }

    test('reads the queued session before checking a source replaced during that read', async ({ configureProvider, framePage, extensionId, serviceWorker, server }, testInfo) => {
        await configureProvider({ apiKey: 'sk-ok', language: 'en' })
        const page = await framePage.open()
        await page.getByRole('button', { name: 'Add dynamic', exact: true }).click()
        await expect.poll(() => page.frame({ name: 'frame-dynamic' }) !== null).toBe(true)
        const frame = framePage.frame(page, 'dynamic')
        await waitForFrameKernelReady(page, frame, extensionId)
        await selectFrameText(page, frame)
        await openFrameCard(frame)
        await expect(frameCard(frame)).toHaveAttribute('data-status', 'completed')
        const target = await nativeFrameTarget(serviceWorker, page, frame)
        await seedSession(serviceWorker, target.windowId)
        const control = await installFrameHandoffControl(serviceWorker, target)
        try {
            await control.holdRead()
            await openButton(frame).click()
            await expect.poll(async () => (await control.state()).reads).toBe(1)
            const state = await control.state()
            expect(state.queries).toEqual([])
            expect(state.nativeQueries).toBe(0)
            expect(state.pending).toHaveLength(1)
            await clickPageControl(page, '#navigate')
            await expect.poll(() => frame.url()).toBe(framePage.origin + '/replacement')
            await control.release(state.pending[0]!)
            await expect.poll(async () => (await control.state()).nativeQueries).toBeGreaterThan(0)
            await control.settle()
            expect((await control.state()).writes.filter(write => write.id !== oldSession.pending?.id)).toEqual([])
            expect(await control.session()).toEqual(oldSession)
            expect(server.requests).toHaveLength(1)
            const current = await nativeFrameTarget(serviceWorker, page, frame)
            expect(current.documentId).not.toBe(target.documentId)
            await capture(control, testInfo, { target, current, session: await control.session(), providerPosts: server.requests.length })
        } finally { await control.restore() }
    })

    test('retains the card and old session after an actual session write rejection', async ({ configureProvider, framePage, serviceWorker, server }, testInfo) => {
        await configureProvider({ apiKey: 'sk-ok', language: 'en' })
        const page = await framePage.open(), frame = page.mainFrame()
        await selectFrameText(page, frame)
        await openFrameCard(frame)
        await expect(frameCard(frame)).toHaveAttribute('data-status', 'completed')
        const target = await nativeFrameTarget(serviceWorker, page, frame)
        await seedSession(serviceWorker, target.windowId)
        const control = await installFrameHandoffControl(serviceWorker, target)
        try {
            await control.rejectWrite()
            await openButton(frame).click()
            await expect(frameCard(frame).getByRole('alert')).toHaveText(commonMessages.en['error.reason.handoff-failed'])
            await expect(frameCard(frame).locator('.ai-card__text')).toHaveText(RESULT)
            expect(await control.session()).toEqual(oldSession)
            expect((await control.state()).writes.map(write => write.phase)).toEqual(['rejected'])
            await capture(control, testInfo, { session: await control.session(), providerPosts: server.requests.length })
            await control.restore()
            await openButton(frame).click()
            await expect(frameCard(frame)).toHaveCount(0)
            expect(server.requests).toHaveLength(1)
        } finally { await control.restore() }
    })

    test('an old successful handoff cannot close the new card opened while its reply was held', async ({ configureProvider, framePage, extensionId, serviceWorker, server }, testInfo) => {
        await configureProvider({ apiKey: 'sk-ok', language: 'en' })
        const page = await framePage.open(), frame = page.mainFrame()
        const original = await selectFrameText(page, frame)
        await openFrameCard(frame)
        await expect(frameCard(frame)).toHaveAttribute('data-status', 'completed')
        const target = await nativeFrameTarget(serviceWorker, page, frame)
        const control = await installFrameHandoffControl(serviceWorker, target)
        const reply = await holdFrameHandoffReply(page, frame, extensionId)
        try {
            await control.arm('getFrame', {})
            await openButton(frame).click()
            await expect.poll(() => reply.state()).toMatchObject({ pending: true, response: { version: 1, type: 'ok' } })
            await expect.poll(async () => accepted(await control.session() as WorkbenchSession | undefined)?.text).toBe(original)
            await frameCard(frame).locator('.ai-card__header').getByRole('button', { name: 'Close', exact: true }).click()
            await selectFrameText(page, frame, '#word')
            await openFrameCard(frame)
            await expect(frameCard(frame)).toHaveAttribute('data-status', 'completed')
            expect(server.requests).toHaveLength(2)
            await reply.release()
            await control.settle()
            await expect.poll(async () => accepted(await control.session() as WorkbenchSession | undefined)?.text).toBe(original)
            await expect(frameCard(frame)).toHaveCount(1)
            await expectQuickOriginal(frameCard(frame), 'Serendipity')
            expect(server.requests).toHaveLength(2)
            await capture(control, testInfo, { authorizedOldSnapshot: accepted(await control.session() as WorkbenchSession | undefined), reply: await reply.state(), newCard: 'Serendipity', explicitProviderPosts: server.requests.length })
            await reply.restore()
            await control.restore()
            await openButton(frame).click()
            await expect(frameCard(frame)).toHaveCount(0)
            await expect.poll(async () => accepted(await session(serviceWorker, target.windowId))?.text).toBe('Serendipity')
            expect(server.requests).toHaveLength(2)
        } finally { try { await reply.restore() } finally { await control.restore() } }
    })
})
