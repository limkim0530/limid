import type { Settings } from '@limid/contracts'
import { expect, test } from '../fixtures/extension'
import { configureWordHover, hoverWord, openWordPanel, translateWordParent, wordData, wordPoint, wordPopup } from '../fixtures/word-hover'
import { WORD_RESULT, wordRequest } from '../fixtures/word-hover-server'
import { finishPageSpeech, pageSpeech, recordPageSpeech } from '../fixtures/inline-speech'
import { freezePageClock, timerClock, workerTimerClock } from '../fixtures/timer-clock'

test.describe('local preview lifecycle', () => {
    for (const term of ['bad', 'limit', 'truncated', 'closed']) test(`hover ${term} preview fails safely, caches failure and retries explicitly with zero data writes`, async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-hover-cases', language: 'en' }); const options = await configureWordHover(context, extensionId), page = await openWordPanel(context, extensionId)
        await translateWordParent(page); const before = await wordData(options)
        await hoverWord(page, page.locator('.translation-result'), term); await expect(wordPopup(page)).toContainText('Preview unavailable')
        expect(server.requests).toHaveLength(2); await expect(wordPopup(page).getByRole('button', { name: 'Save word', exact: true })).toBeDisabled()
        await page.keyboard.press('Escape'); await hoverWord(page, page.locator('.translation-result'), term); await expect(wordPopup(page)).toContainText('Preview unavailable'); expect(server.requests).toHaveLength(2)
        await wordPopup(page).getByRole('button', { name: 'Retry', exact: true }).click(); await expect.poll(() => server.requests.length).toBe(3); await expect(wordPopup(page)).toContainText('Preview unavailable')
        expect((await wordData(options)).history).toEqual(before.history); expect((await wordData(options)).vocabulary).toEqual(before.vocabulary)
    })
    test('closing a held preview aborts its independent port and a new term adopts only its own completion', async ({ configureProvider, context, extensionId, server, serviceWorker }) => {
        await configureProvider({ apiKey: 'sk-hover', language: 'en' }); const options = await configureWordHover(context, extensionId), page = await openWordPanel(context, extensionId)
        await translateWordParent(page); const before = await wordData(options), release = server.holdNextStream()
        const workerClock = await workerTimerClock(serviceWorker, [15_000, 20_000]), clock = await timerClock(page, extensionId, { delays: [25_000] })
        await hoverWord(page, page.locator('.translation-result')); await expect(wordPopup(page)).toContainText('Loading'); await expect.poll(() => server.requests.length).toBe(2)
        await page.keyboard.press('Escape'); await expect.poll(() => server.requests[1]?.aborted).toBe(true); release()
        await workerClock.runFor(20_000); await clock.runFor(25_000); await clock.dispose(); await workerClock.dispose()
        await hoverWord(page, page.locator('.translation-result'), 'readers'); await expect(wordPopup(page)).toContainText('attentive and thoughtful'); expect(wordRequest(server.requests.at(-1)!)).toEqual({ mode: 'preview', term: 'readers' })
        expect((await wordData(options)).history).toEqual(before.history); expect((await wordData(options)).vocabulary).toEqual(before.vocabulary)
    })
    test('a new settings revision retires a ready cache and requires a new native intent', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-hover', language: 'en' }); const options = await configureWordHover(context, extensionId), page = await openWordPanel(context, extensionId)
        await translateWordParent(page); await hoverWord(page, page.locator('.translation-result')); await expect(wordPopup(page)).toContainText('attentive and thoughtful')
        const clock = await timerClock(page, extensionId, { delays: [300, 180], frames: true })
        await options.evaluate(async () => { const { settings }: { settings: Settings } = await chrome.storage.local.get('settings'); settings.revision++; await chrome.storage.local.set({ settings }) })
        await expect(wordPopup(page)).toHaveCount(0); await clock.runFor(450); expect(server.requests).toHaveLength(2); await clock.dispose()
        await hoverWord(page, page.locator('.translation-result')); await expect(wordPopup(page)).toContainText('attentive and thoughtful'); expect(server.requests).toHaveLength(3)
    })
    test('null IPA, raw Copy and word speech stay independent from the parent', async ({ configureProvider, context, extensionId, server }) => {
        await recordPageSpeech(context); await configureProvider({ apiKey: 'sk-hover-unknown', language: 'en' }); const options = await configureWordHover(context, extensionId), page = await openWordPanel(context, extensionId)
        await translateWordParent(page); expect(await pageSpeech(page)).toEqual([])
        await hoverWord(page, page.locator('.translation-result'), 'unknown'); await expect(wordPopup(page)).toContainText('attentive and thoughtful'); await expect(wordPopup(page).locator('span').filter({ hasText: '/wɜːd/' })).toHaveCount(0)
        await wordPopup(page).getByRole('button', { name: 'Pronounce', exact: true }).click(); await expect.poll(async () => (await pageSpeech(page)).length).toBe(1); expect((await pageSpeech(page))[0]?.text).toBe('unknown')
        await page.getByRole('button', { name: 'Listen', exact: true }).click(); await expect.poll(async () => (await pageSpeech(page)).length).toBe(2)
        expect((await pageSpeech(page))[1]?.text).toBe('unknown readers learn careful words. العربية 𐐀𐐁 école. Reliable vocabulary and cooperate. Curious Useful | Term | Meaning | | lucid | clear | Linked coded and $x^2$. HTML')
        await finishPageSpeech(page, 0, 'network'); expect((await pageSpeech(page))[1]?.cancelled).toBe(false)
        await context.grantPermissions(['clipboard-read', 'clipboard-write']); await page.getByRole('button', { name: 'Copy', exact: true }).click()
        const raw = WORD_RESULT.replace('Careful', 'unknown')
        const copied = await page.evaluate(() => navigator.clipboard.readText()); expect(copied).toBe(process.platform === 'win32' ? raw.replaceAll('\n', '\r\n') : raw)
        expect(server.requests).toHaveLength(2); expect((await wordData(options)).history).toHaveLength(1)
    })
    test('native departure before the next frame retires the pending word lookup', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-hover', language: 'en' }); await configureWordHover(context, extensionId); const page = await openWordPanel(context, extensionId); await translateWordParent(page)
        const point = await wordPoint(page.locator('.translation-result'), 'careful'), cdp = await context.newCDPSession(page)
        // Pause only this test page's scheduling: both trusted inputs precede the next animation frame.
        await freezePageClock(page)
        await page.evaluate(() => {
            const root = document.querySelector('.translation-result')!
            root.addEventListener('pointermove', event => root.setAttribute('data-native-word-move', String(event.isTrusted)), { once: true })
            root.addEventListener('pointerleave', event => root.setAttribute('data-native-word-leave', String(event.isTrusted)), { once: true })
        })
        try {
            await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point })
            await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 })
            await expect(page.locator('.translation-result')).toHaveAttribute('data-native-word-move', 'true')
            await expect(page.locator('.translation-result')).toHaveAttribute('data-native-word-leave', 'true')
            await page.clock.runFor(450); await expect(wordPopup(page)).toHaveCount(0); expect(server.requests).toHaveLength(1)
            await page.clock.resume()
            await hoverWord(page, page.locator('.translation-result')); await expect(wordPopup(page)).toContainText('attentive and thoughtful')
            expect(server.requests).toHaveLength(2)
        } finally { await page.clock.resume(); await cdp.detach() }
    })
})
