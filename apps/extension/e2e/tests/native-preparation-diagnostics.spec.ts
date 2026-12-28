import { test } from '../fixtures/frame-test'
import { expect } from '../fixtures/extension'
import { nativeFrameTarget, selectFrameControl, waitForFrameKernelReady } from '../fixtures/frame-context'
import { FRAME_CONTROL_VALUE } from '../fixtures/frame-page'
import { readPreparationReport, withPreparationDiagnostics } from '../fixtures/native-preparation-diagnostics'

test.describe('controlled preparation evidence', () => {
    test('keeps a controlled Error sentinel after real native control selection and saves failed evidence without requests', async ({ configureProvider, framePage, extensionId, serviceWorker, server }, info) => {
        await configureProvider({ apiKey: 'sk-ok', language: 'en', theme: 'light' })
        const page = await framePage.open(), frame = framePage.frame(page, 'cross'), sentinel = new Error('Controlled preparation sentinel')
        await waitForFrameKernelReady(page, frame, extensionId)
        await expect(withPreparationDiagnostics({ enabled: true, page, target: frame, selector: '#field', testInfo: info, case: 'control-textarea', origin: 'controlled', expectedText: 'hello world',
            presentation: { language: 'en', theme: 'light' }, requests: () => server.requests, identity: frame => nativeFrameTarget(serviceWorker, page, frame) }, async marker => {
            await selectFrameControl(page, frame, '#field', 7, 11, marker)
            throw sentinel
        })).rejects.toBe(sentinel)
        const report = readPreparationReport(info)
        expect(report.outcome).toMatchObject({ status: 'failed', errorName: 'Error' }); expect(report.toolErrors).toEqual([])
        expect(report.documents.map(owner => owner.status)).toEqual(['collected', 'collected'])
        expect(report.documents[1]?.observation?.final?.control).toMatchObject({ start: 7, end: 18 })
        expect(report.documents[1]?.observation?.timeline.events.some(event => event.type === 'keydown' && event.trusted)).toBe(true)
        expect(report.screenshot.path).not.toBeNull(); expect(report.screenshot.reason).toBeNull()
        await expect(frame.locator('#field')).toHaveValue(FRAME_CONTROL_VALUE); expect(server.requests).toHaveLength(0)
        expect(report.focusMode.emulated).toBe(true); expect(report.nativeWindow.reason).toBe('ordinary-context-has-no-native-owner')
        expect(JSON.stringify(report)).not.toContain(FRAME_CONTROL_VALUE)
    })
    test('rejects a controlled same-URL same-realm Document replacement and late events without requests', async ({ configureProvider, openFixturePage, serviceWorker, server }, info) => {
        await configureProvider({ apiKey: 'sk-ok', language: 'en', theme: 'light' })
        const page = await openFixturePage('editing'), originalUrl = page.url()
        await withPreparationDiagnostics({ enabled: true, page, selector: '#ta', testInfo: info, case: 'control-textarea', origin: 'controlled', expectedText: 'hello world',
            presentation: { language: 'en', theme: 'light' }, requests: () => server.requests, identity: frame => nativeFrameTarget(serviceWorker, page, frame) }, async () => {
            await page.evaluate(() => {
                const originalDocument = document
                document.open()
                // eslint-disable-next-line @typescript-eslint/no-deprecated -- Explicit same-realm replacement risk, never a product fallback.
                document.write('<!doctype html><html><body><textarea id="ta">replacement-private-value</textarea></body></html>')
                document.close()
                if (document !== originalDocument) throw new Error('The controlled replacement did not retain its realm')
            })
        })
        const report = readPreparationReport(info), before = JSON.stringify(report)
        expect(page.url()).toBe(originalUrl); expect(report.documents).toHaveLength(1)
        expect(report.documents[0]).toMatchObject({ status: 'replaced', observation: { final: null } }); expect(report.collectionStatus).toBe('partial')
        expect(report.documents[0]?.nativeIdentity.status).toBe('readable'); expect(server.requests).toHaveLength(0)
        await page.evaluate(() => { window.dispatchEvent(new Event('focus')); document.dispatchEvent(new Event('selectionchange')) })
        expect(JSON.stringify(readPreparationReport(info))).toBe(before); expect(before).not.toContain('replacement-private-value')
    })
})
