import { expect } from '../fixtures/extension'
import { test } from '../fixtures/frame-test'
import { frameCard, openFrameCard, selectFrameText, waitForFrameKernelReady } from '../fixtures/frame-context'
import { configureWordHover, wordData, wordPoint } from '../fixtures/word-hover'
import { wordRequest } from '../fixtures/word-hover-server'
import { frameText } from '../fixtures/frame-page'
import { withBlankFrameSelectionDiagnostics } from '../fixtures/frame-selection-diagnostics'
import { timerClock, workerTimerClock } from '../fixtures/timer-clock'

test.describe('native iframe word ownership', () => {
    for (const name of ['same', 'cross', 'blank', 'srcdoc'] as const) test(`${name} frame keeps preview, dictionary and Back in its own Shadow root and aborts on document replacement`, async ({ configureProvider, context, extensionId, framePage, server, serviceWorker }, testInfo) => {
        await configureProvider({ apiKey: 'sk-hover', language: 'en', quickCard: { layout: 'compact', startPinned: true } })
        const options = await configureWordHover(context, extensionId), page = await framePage.open(), frame = framePage.frame(page, name)
        await waitForFrameKernelReady(page, frame, extensionId)
        await withBlankFrameSelectionDiagnostics({ enabled: name === 'blank', page, frame, extensionId, testInfo, origin: 'natural', expectedText: frameText('Blank'), presentation: { language: 'en', theme: 'system' } }, async marker => {
            await selectFrameText(page, frame, '#text', marker); await openFrameCard(frame, marker)
        })
        const card = frameCard(frame), result = card.locator('.ai-card__result'), popup = frame.locator('.ai-word-popup')
        await expect(card).toHaveAttribute('data-status', 'completed'); await expect(result.locator('.ai-math').first()).toHaveAttribute('data-enhanced', 'math')
        const parent = await result.textContent(), before = await wordData(options)
        const point = await wordPoint(result, 'careful'); await page.mouse.move(point.x, point.y); await expect(popup).toContainText('attentive and thoughtful')
        expect(await frame.locator('limid-quick-ui').evaluate(host => host.shadowRoot?.querySelector('.ai-word-popup')?.getRootNode() === host.shadowRoot)).toBe(true)
        const bounds = await popup.evaluate(element => { const rect = element.getBoundingClientRect(); return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: document.documentElement.clientWidth, height: document.documentElement.clientHeight } })
        expect(bounds.left).toBeGreaterThanOrEqual(8); expect(bounds.top).toBeGreaterThanOrEqual(8); expect(bounds.right).toBeLessThanOrEqual(bounds.width - 8); expect(bounds.bottom).toBeLessThanOrEqual(bounds.height - 8)
        expect((await wordData(options)).history).toEqual(before.history)
        await popup.getByRole('button', { name: 'Open full definition', exact: true }).click(); await expect(card.locator('.dictionary-term')).toHaveText('careful'); await expect(card).toHaveAttribute('data-status', 'completed')
        await expect(frame.locator('limid-quick-ui')).toHaveAttribute('data-layout', 'standard')
        await card.getByRole('button', { name: 'Back', exact: true }).click(); await expect(result).toHaveText(parent!); await expect(frame.locator('limid-quick-ui')).toHaveAttribute('data-layout', 'compact')
        expect(server.requests.map(wordRequest)).toEqual([{ mode: 'ordinary' }, { mode: 'preview', term: 'careful' }, { mode: 'details', term: 'careful' }])
        for (const other of page.frames().filter(other => other !== frame)) await expect(frameCard(other)).toHaveCount(0)
        const afterDetails = await wordData(options), otherPoint = await wordPoint(result, 'readers')
        const workerClock = await workerTimerClock(serviceWorker, [15_000, 20_000]), clock = await timerClock(page, extensionId, { frame, delays: [25_000] })
        const release = server.holdNextStream()
        try {
            await page.mouse.move(otherPoint.x, otherPoint.y); await expect(popup).toContainText('Loading'); await expect.poll(() => server.requests.length).toBe(4)
            await frame.goto((name === 'cross' ? framePage.crossOrigin : framePage.origin) + '/replacement'); await expect.poll(() => server.requests.at(-1)?.aborted).toBe(true); release()
            await workerClock.runFor(20_000)
            expect(server.requests).toHaveLength(4)
            await expect(frame.locator('limid-quick-ui')).toHaveCount(0); expect((await wordData(options)).history).toEqual(afterDetails.history)
        } finally { release(); await workerClock.dispose(); await clock.dispose() }
    })
})
