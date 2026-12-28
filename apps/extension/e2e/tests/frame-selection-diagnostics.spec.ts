import { readdirSync, readFileSync } from 'node:fs'
import type { TestInfo } from '@playwright/test'
import { expect } from '../fixtures/extension'
import { test } from '../fixtures/frame-test'
import { frameTrigger, openFrameKernelReadOnly, selectFrameText, waitForFrameKernelReady } from '../fixtures/frame-context'
import { frameText } from '../fixtures/frame-page'
import { withBlankFrameSelectionDiagnostics } from '../fixtures/frame-selection-diagnostics'
import type { SelectionDiagnosticReport } from '../fixtures/frame-selection-diagnostics-types'

function report(testInfo: TestInfo): SelectionDiagnosticReport {
    const names = readdirSync(testInfo.outputPath()).filter(name => /^blank-frame-selection-.*\.json$/.test(name))
    expect(names).toHaveLength(1)
    return JSON.parse(readFileSync(testInfo.outputPath(names[0]!), 'utf8')) as SelectionDiagnosticReport
}

test.describe('bounded blank selection diagnostics (controlled)', () => {
    test('real blank scrolling records mount, trusted scroll and removal while preserving the original error', async ({ configureProvider, framePage, extensionId, server }, testInfo) => {
        await configureProvider({ apiKey: 'sk-ok', language: 'en' })
        const page = await framePage.open(), frame = framePage.frame(page, 'blank')
        await waitForFrameKernelReady(page, frame, extensionId)
        // Controlled preparation only. The three natural scenarios retain their original DOM and geometry.
        await frame.evaluate(() => { const spacer = document.createElement('div'); spacer.style.height = '1800px'; document.body.append(spacer) })
        const original = new Error('Controlled original callback sentinel after a real scroll')
        await expect(withBlankFrameSelectionDiagnostics({ enabled: true, page, frame, extensionId, testInfo, origin: 'controlled', expectedText: frameText('Blank'), presentation: { language: 'en', theme: 'system' } }, async marker => {
            expect(await selectFrameText(page, frame, '#text', marker)).toBe(frameText('Blank'))
            await expect(frameTrigger(frame)).toBeVisible()
            const before = await frame.evaluate(() => window.scrollY)
            marker?.mark('scroll-start')
            await frame.evaluate(() => window.scrollTo(0, 100))
            await expect.poll(() => frame.evaluate(() => window.scrollY)).toBeGreaterThan(before)
            marker?.mark('scroll-complete')
            await expect(frameTrigger(frame)).toHaveCount(0)
            throw original
        })).rejects.toBe(original)
        expect(server.requests).toHaveLength(0)
        const data = report(testInfo), root = data.documents.find(owner => owner.label === 'root')!, blank = data.documents.find(owner => owner.label === 'blank')!
        expect(data.origin).toBe('controlled'); expect(data.outcome).toMatchObject({ status: 'failed', errorName: 'Error' }); expect(data.toolErrors).toEqual([])
        expect(root.observation!.timeline.events.some(event => event.type === 'scroll' && event.trusted)).toBe(true)
        const events = blank.observation!.timeline.events, mount = events.find(event => event.type === 'host-added'), scroll = events.find(event => event.type === 'scroll' && event.viewport.scrollY > 0), removal = events.find(event => event.type === 'host-removed')
        expect(events.some(event => event.type === 'pointerup' && event.trusted && event.selection.length === frameText('Blank').length)).toBe(true)
        expect(mount).toBeDefined(); expect(scroll?.trusted).toBe(true); expect(removal).toBeDefined()
        expect(mount!.seq).toBeLessThan(removal!.seq)
        // Existing capture handlers can deliver removal mutations before our scroll listener is called.
        // Keep callback seq intact; compare the original native event's creation timestamp separately.
        expect(mount!.now).toBeLessThan(scroll!.eventTimeStamp!); expect(scroll!.eventTimeStamp!).toBeLessThanOrEqual(removal!.now)
        expect(blank.observation!.final!.viewport.scrollY).toBeGreaterThan(0); expect(blank.status).toBe('collected')
        expect(data.screenshot.path).not.toBeNull()
    })

    test('same-URL document.open replacement retires the original token and excludes new trusted selection', async ({ configureProvider, framePage, extensionId, server }, testInfo) => {
        await configureProvider({ apiKey: 'sk-ok', language: 'en' })
        const page = await framePage.open(), frame = framePage.frame(page, 'blank')
        await waitForFrameKernelReady(page, frame, extensionId)
        const beforeUrl = frame.url()
        const originalProbe = await openFrameKernelReadOnly(page, frame, extensionId)
        try {
            await withBlankFrameSelectionDiagnostics({ enabled: true, page, frame, extensionId, testInfo, origin: 'controlled', expectedText: frameText('Blank'), presentation: { language: 'en', theme: 'system' }, screenshot: 'always' }, async marker => {
                expect(await selectFrameText(page, frame, '#text', marker)).toBe(frameText('Blank'))
                await expect(frameTrigger(frame)).toBeVisible()
                await frame.evaluate(() => {
                    document.open()
                    // eslint-disable-next-line @typescript-eslint/no-deprecated -- Exercise the fixture's real same-URL Document replacement, not a synthetic navigation event.
                    document.write('<!doctype html><html><head><meta charset="utf-8"></head><body><p id="text">Replacement</p></body></html>')
                    document.close()
                })
                await frame.locator('#text').click({ clickCount: 2 })
                await expect.poll(() => frame.evaluate(() => document.getSelection()?.toString().trim())).toBe('Replacement')
                expect(await originalProbe.read()).toMatchObject({ status: 'unavailable' })
            })
            expect(frame.url()).toBe(beforeUrl); expect(server.requests).toHaveLength(0)
            const data = report(testInfo), blank = data.documents.find(owner => owner.label === 'blank')!, root = data.documents.find(owner => owner.label === 'root')!
            expect(data.origin).toBe('controlled'); expect(data.outcome.status).toBe('passed'); expect(root.status).toBe('collected')
            expect(blank.status).toBe('replaced'); expect(blank.missingReason).not.toBeNull(); expect(blank.observation!.final).toBeNull()
            expect(blank.observation!.token).toBe(data.runId + ':blank')
            expect(blank.observation!.timeline.events.every(event => event.selection.length !== 'Replacement'.length)).toBe(true)
            expect(blank.kernel.metadata!.contextUniqueId).not.toBeNull()
            // document.open can keep the JS realm but must not authorize a new document's Kernel read.
            expect(blank.kernel.final.status).toBe('unavailable')
            expect(data.toolErrors.every(error => error.stage === 'blank:collect')).toBe(true)
            expect(data.screenshot.path).not.toBeNull()
        } finally { await originalProbe.dispose() }
    })
})
