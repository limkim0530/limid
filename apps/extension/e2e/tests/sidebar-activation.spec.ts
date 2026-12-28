import { test, expect } from '../fixtures/extension'
import { observeRecordActivation } from '../fixtures/record-activation'
import { showRecordDetails } from '../fixtures/panel-records'
import type { HistoryItemV1 } from '@limid/contracts'
import type { BrowserContext, Page } from '@playwright/test'

async function records(context: BrowserContext, extensionId: string, kind: 'history' | 'vocabulary', empty = false): Promise<Page> {
    const page = await context.newPage()
    await page.goto(`chrome-extension://${extensionId}/options.html`)
    if (!empty) await page.evaluate(async kind => {
        if (kind === 'vocabulary') {
            await chrome.runtime.sendMessage({ version: 1, type: 'vocabulary.collect', payload: { term: 'bank', description: 'A saved explanation.', sourceLanguage: 'en', targetLanguage: 'zh-Hans' } })
        } else {
            const item: HistoryItemV1 = { schemaVersion: 1, outputRenderingFormat: 'inherit', id: 'test-focus', dedupeKey: '8'.repeat(64), createdAt: 1, updatedAt: 2,
                text: 'A saved passage.', result: 'A saved result.', actionId: 'translate', actionName: 'Translate', providerId: 'e2e', providerName: 'E2E provider', modelId: 'gpt-4o-mini', sourceLanguage: 'en', targetLanguage: 'zh-Hans', surface: 'workbench', favorite: false }
            const reply: { type: string } = await chrome.runtime.sendMessage({ version: 1, type: 'history.import', payload: { items: [item] } })
            if (reply?.type !== 'history.imported') throw new Error('The Options history import did not complete')
        }
    }, kind)
    await page.goto(`chrome-extension://${extensionId}/sidepanel.html`)
    await page.getByRole('button', { name: kind === 'history' ? 'History' : 'Vocabulary', exact: true }).click()
    await expect(page.locator('.record-panel')).toHaveAttribute('aria-busy', 'false')
    await expect(page.locator('.record-item')).toHaveCount(empty ? 0 : 1)
    const activation = await context.newCDPSession(page)
    await activation.send('Emulation.setFocusEmulationEnabled', { enabled: false })
    await activation.detach()
    return page
}

for (const kind of ['history', 'vocabulary'] as const) {
    for (const target of ['search', 'non-input'] as const) {
        test(`${kind} real page activation into ${target} keeps records, details, statistics and user focus without a loading insertion`, async ({ configureProvider, context, extensionId, server }, info) => {
            await configureProvider({ apiKey: 'sk-ok', language: 'en' })
            const page = await records(context, extensionId, kind)
            const detail = await showRecordDetails(page.locator('.record-item'))
            if (kind === 'vocabulary') await expect(detail.locator('.ai-markdown')).toBeVisible()
            const before = await page.locator('.record-panel').innerText()
            const control = await observeRecordActivation(page, kind)
            try {
                await control.hold()
                const outside = await context.newPage(); await outside.goto(server.pageUrl('basic')); await outside.bringToFront()
                await page.bringToFront()
                const destination = target === 'search' ? page.getByRole('searchbox') : page.locator('.record-summary')
                await destination.click()
                const focus = await page.evaluate(() => ({ tag: document.activeElement?.tagName, id: document.activeElement?.id, className: document.activeElement?.className }))
                await control.waitHeld()
                await expect(detail).toBeVisible()
                await expect(page.locator('.record-panel')).toHaveAttribute('aria-busy', 'false')
                expect(await page.locator('.record-panel').innerText()).toBe(before)
                await expect(page.locator('.record-status, .record-panel .empty-inline')).toHaveCount(0)
                if (target === 'search') await expect(destination).toBeFocused()
                const pending = await control.snapshot()
                expect(pending.calls).toHaveLength(2)
                expect(pending.events.some(event => event.trusted && (event.type === 'focus' || event.visibility === 'visible'))).toBe(true)
                await control.release()
                await expect(detail).toBeVisible()
                expect(await page.evaluate(() => ({ tag: document.activeElement?.tagName, id: document.activeElement?.id, className: document.activeElement?.className }))).toEqual(focus)
                const after = await control.snapshot()
                expect(after).toMatchObject({ statuses: 0, emptyStates: 0, busyStates: 0 })
                expect(server.requests).toHaveLength(0)
                await info.attach('activation-observation', { body: JSON.stringify({ kind, target, before, pending, after, focus }), contentType: 'application/json' })
            } finally { await control.restore() }
        })
    }
    test(`${kind} real activation retains the confirmed empty-state element`, async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-ok', language: 'en' })
        const page = await records(context, extensionId, kind, true)
        const empty = page.locator('.record-panel .empty-inline')
        await expect(empty).toBeVisible()
        await empty.evaluate(element => { element.setAttribute('data-test-empty', 'original') })
        const control = await observeRecordActivation(page, kind)
        try {
            await control.hold()
            const outside = await context.newPage(); await outside.goto(server.pageUrl('basic')); await outside.bringToFront()
            await page.bringToFront(); await page.getByRole('searchbox').click()
            await control.waitHeld()
            await expect(empty).toHaveAttribute('data-test-empty', 'original')
            await expect(page.locator('.record-panel')).toHaveAttribute('aria-busy', 'false')
            await control.release()
            await expect(empty).toHaveAttribute('data-test-empty', 'original')
            expect(await control.snapshot()).toMatchObject({ statuses: 0, emptyStates: 0, busyStates: 0 })
            expect(server.requests).toHaveLength(0)
        } finally { await control.restore() }
    })
    test(`${kind} a failed activation keeps readable details and a real Retry uses foreground loading`, async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-ok', language: 'en' })
        const page = await records(context, extensionId, kind)
        const detail = await showRecordDetails(page.locator('.record-item'))
        const control = await observeRecordActivation(page, kind)
        try {
            await control.hold()
            const outside = await context.newPage(); await outside.goto(server.pageUrl('basic')); await outside.bringToFront()
            await page.bringToFront(); await page.getByRole('searchbox').click()
            await control.waitHeld(); await control.release(true)
            await expect(page.locator('.record-panel .alert')).toBeVisible()
            await expect(detail).toBeVisible()
            await expect(page.locator('.record-status')).toHaveCount(0)
            await control.hold()
            await page.getByRole('button', { name: 'Retry', exact: true }).click()
            await control.waitHeld()
            await expect(page.locator('.record-status')).toHaveText('Loading…')
            await expect(page.locator('.record-panel')).toHaveAttribute('aria-busy', 'true')
            await control.release()
            await expect(page.locator('.record-panel')).toHaveAttribute('aria-busy', 'false')
            await expect(page.locator('.record-panel .alert')).toHaveCount(0)
            await expect(detail).toBeVisible()
            expect(server.requests).toHaveLength(0)
        } finally { await control.restore() }
    })
}
