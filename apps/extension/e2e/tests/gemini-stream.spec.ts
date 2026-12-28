import type { HistoryPage, VocabularyPage } from '@limid/contracts'
import type { BrowserContext, Page } from '@playwright/test'
import { card, expect, selectElementText, test, trigger, retryTranslation, openResultOptions } from '../fixtures/extension'

const RESULT = '敏捷的棕色狐狸跳过了懒狗。'
const stages = ['first', 'middle', 'finish'] as const

async function workspace(context: BrowserContext, extensionId: string): Promise<Page> {
    const page = await context.newPage()
    await page.goto(`chrome-extension://${extensionId}/sidepanel.html`)
    await expect(page.locator('#workbench-input')).toBeVisible()
    return page
}

async function translate(page: Page, text = 'Serendipity'): Promise<void> {
    await page.locator('#workbench-input').fill(text)
    await page.locator('.run-bar').getByRole('button', { name: 'Translate', exact: true }).click()
}

async function rows(page: Page) {
    return page.evaluate(async () => {
        const history: unknown = await chrome.runtime.sendMessage({ version: 1, type: 'history.list', payload: { limit: 100 } })
        const vocabulary: unknown = await chrome.runtime.sendMessage({ version: 1, type: 'vocabulary.list', payload: { limit: 100 } })
        return { history: (history as { payload: HistoryPage }).payload.items, vocabulary: (vocabulary as { payload: VocabularyPage }).payload.items }
    })
}

test.describe('Gemini custom null-error streams', () => {
    for (const stage of stages) {
        test(`Panel custom completes with a null error in the ${stage} frame`, async ({ configureProvider, context, extensionId, server }) => {
            await configureProvider({ protocol: 'gemini-generate-content', dialect: 'custom', apiKey: `sk-gemini-null-${stage}` })
            const page = await workspace(context, extensionId)
            await translate(page)
            await expect(page.locator('main')).toHaveAttribute('data-status', 'completed')
            await expect(page.locator('.translation-result')).toHaveText(RESULT)
            const stored = await rows(page)
            expect(stored.history).toHaveLength(1)
            expect(stored.history[0]).toMatchObject({ text: 'Serendipity', result: RESULT, usage: { inputTokens: 20, outputTokens: 12 } })
            expect(stored.vocabulary).toEqual([])
            expect(server.requests).toHaveLength(1)
            expect(server.requests[0]?.completed).toBe(true)
            expect(server.requests[0]?.protocol).toBe('gemini-generate-content')
            expect(await page.content()).not.toContain('private-reasoning-marker')
        })

        test(`Panel standard rejects the same null error in the ${stage} frame`, async ({ configureProvider, context, extensionId, server }) => {
            await configureProvider({ protocol: 'gemini-generate-content', dialect: 'standard', apiKey: `sk-gemini-null-${stage}` })
            const page = await workspace(context, extensionId)
            await translate(page)
            await expect(page.locator('main')).toHaveAttribute('data-status', 'failed')
            await expect(page.getByRole('alert')).toHaveAttribute('data-code', 'PROVIDER_UNAVAILABLE')
            const partial = stage === 'first' ? '' : stage === 'middle' ? '敏捷的棕色' : RESULT
            if (partial) await expect(page.locator('.translation-result')).toHaveText(partial)
            else await expect(page.locator('.translation-result')).toHaveCount(0)
            expect(await rows(page)).toEqual({ history: [], vocabulary: [] })
            expect(server.requests).toHaveLength(1)
            await openResultOptions(page); await expect(page.getByRole('button', { name: 'Retry', exact: true })).toBeVisible()
        })
    }

    test('Quick custom completes, copies the actual text and explicitly saves the selected word once', async ({ configureProvider, context, extensionId, openFixturePage, server }) => {
        await configureProvider({ protocol: 'gemini-generate-content', apiKey: 'sk-gemini-null' })
        const panel = await workspace(context, extensionId)
        const page = await openFixturePage('word')
        await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: server.baseUrl })
        await selectElementText(page, '#word')
        await trigger(page).click()
        const quick = card(page)
        await expect(quick).toHaveAttribute('data-status', 'completed')
        await expect(quick.locator('.ai-card__text')).toHaveText(RESULT)
        await quick.getByRole('button', { name: 'Copy', exact: true }).click()
        await expect(quick.getByRole('button', { name: 'Copied', exact: true })).toBeVisible()
        expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(RESULT)
        const saveWord = quick.getByRole('button', { name: 'Save word', exact: true })
        await saveWord.click()
        await expect(quick.getByRole('button', { name: 'Saved', exact: true })).toBeVisible()
        const stored = await rows(panel)
        expect(stored.history).toHaveLength(1)
        expect(stored.history[0]).toMatchObject({ text: 'Serendipity', result: RESULT, usage: { inputTokens: 20, outputTokens: 12 }, surface: 'quick' })
        expect(stored.vocabulary).toHaveLength(1)
        expect(stored.vocabulary[0]).toMatchObject({ term: 'Serendipity', description: RESULT })
        expect(server.requests).toHaveLength(1)
    })

    test('Quick standard preserves its safe failure and never saves the null response', async ({ configureProvider, context, extensionId, openFixturePage, server }) => {
        await configureProvider({ protocol: 'gemini-generate-content', dialect: 'standard', apiKey: 'sk-gemini-null' })
        const panel = await workspace(context, extensionId)
        const page = await openFixturePage('word')
        await selectElementText(page, '#word')
        await trigger(page).click()
        await expect(card(page)).toHaveAttribute('data-status', 'failed')
        await expect(card(page).locator('[data-code="PROVIDER_UNAVAILABLE"]')).toBeVisible()
        await expect(card(page).getByRole('button', { name: 'Retry', exact: true })).toBeVisible()
        await expect(card(page).getByRole('button', { name: 'Save word', exact: true })).toHaveCount(0)
        expect(await rows(panel)).toEqual({ history: [], vocabulary: [] })
        expect(server.requests).toHaveLength(1)
    })

    for (const scenario of [
        { key: 'sk-gemini-null-only', code: 'STREAM_INTERRUPTED', partial: false },
        { key: 'sk-gemini-usage-only', code: 'STREAM_INTERRUPTED', partial: false },
        { key: 'sk-gemini-cut', code: 'STREAM_INTERRUPTED', partial: true },
        { key: 'sk-gemini-blocked', code: 'CONTENT_BLOCKED', partial: true },
        { key: 'sk-gemini-prompt-block', code: 'CONTENT_BLOCKED', partial: false },
        { key: 'sk-gemini-error', code: 'PROVIDER_UNAVAILABLE', partial: true },
        { key: 'sk-gemini-stop-error', code: 'PROVIDER_UNAVAILABLE', partial: true },
        { key: 'sk-500', code: 'PROVIDER_UNAVAILABLE', partial: false },
    ]) {
        test(`Panel keeps ${scenario.key} failed with zero success bookkeeping`, async ({ configureProvider, context, extensionId, server }) => {
            await configureProvider({ protocol: 'gemini-generate-content', apiKey: scenario.key })
            const page = await workspace(context, extensionId)
            await translate(page)
            await expect(page.locator('main')).toHaveAttribute('data-status', 'failed')
            await expect(page.getByRole('alert')).toHaveAttribute('data-code', scenario.code)
            await expect(page.getByRole('alert')).not.toContainText('private-error-marker')
            if (scenario.partial) await expect(page.locator('.translation-result')).toHaveText('敏捷的')
            expect(await rows(page)).toEqual({ history: [], vocabulary: [] })
            expect(server.requests).toHaveLength(1)
            if (scenario.code === 'CONTENT_BLOCKED') await expect(page.getByRole('button', { name: 'Retry', exact: true })).toHaveCount(0)
        })
    }

    test('null MAX_TOKENS completes as truncated with usage and one history entry', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ protocol: 'gemini-generate-content', apiKey: 'sk-gemini-limit' })
        const page = await workspace(context, extensionId)
        await translate(page)
        await expect(page.locator('main')).toHaveAttribute('data-status', 'completed')
        await expect(page.locator('.truncated-hint')).toContainText('output limit')
        const stored = await rows(page)
        expect(stored.history).toHaveLength(1)
        expect(stored.history[0]).toMatchObject({ result: '敏捷的', resultTruncated: true, usage: { inputTokens: 20, outputTokens: 12 } })
        expect(server.requests).toHaveLength(1)
    })

    test('Panel Stop aborts a slow null stream; explicit Retry sends one new POST', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ protocol: 'gemini-generate-content', apiKey: 'sk-gemini-null' })
        const page = await workspace(context, extensionId)
        const release = server.holdNextStream()
        try {
            await translate(page)
            await expect(page.locator('.translation-result')).toHaveText('敏捷')
            await page.getByRole('button', { name: 'Stop', exact: true }).click()
            await expect(page.locator('main')).toHaveAttribute('data-status', 'cancelled')
            await expect.poll(() => server.requests[0]?.aborted).toBe(true)
            release()
            expect(await rows(page)).toEqual({ history: [], vocabulary: [] })
            expect(server.requests).toHaveLength(1)
            await retryTranslation(page)
            await expect(page.locator('main')).toHaveAttribute('data-status', 'completed')
            await expect(page.locator('.translation-result')).toHaveText(RESULT)
            expect(server.requests).toHaveLength(2)
            expect((await rows(page)).history).toHaveLength(1)
        } finally { release() }
    })

    test('Quick Stop aborts a slow null stream; Retry completes only the new request', async ({ configureProvider, context, extensionId, openFixturePage, server }) => {
        await configureProvider({ protocol: 'gemini-generate-content', apiKey: 'sk-gemini-null' })
        const panel = await workspace(context, extensionId)
        const page = await openFixturePage('word')
        const release = server.holdNextStream()
        try {
            await selectElementText(page, '#word')
            await trigger(page).click()
            await expect(card(page).locator('.ai-card__text')).toHaveText('敏捷')
            await card(page).getByRole('button', { name: 'Stop', exact: true }).click()
            await expect(card(page)).toHaveAttribute('data-status', 'cancelled')
            await expect.poll(() => server.requests[0]?.aborted).toBe(true)
            release()
            expect(await rows(panel)).toEqual({ history: [], vocabulary: [] })
            expect(server.requests).toHaveLength(1)
            await retryTranslation(card(page))
            await expect(card(page)).toHaveAttribute('data-status', 'completed')
            await expect(card(page).locator('.ai-card__text')).toHaveText(RESULT)
            expect(server.requests).toHaveLength(2)
            expect((await rows(panel)).history).toHaveLength(1)
        } finally { release() }
    })

    for (const oldSurface of ['Panel', 'Quick'] as const) {
        test(`saving standard settings isolates a new request from the held custom ${oldSurface}`, async ({ configureProvider, context, extensionId, openFixturePage, server }) => {
            await configureProvider({ protocol: 'gemini-generate-content', apiKey: 'sk-gemini-null' })
            const panel = await workspace(context, extensionId)
            const page = await openFixturePage('word')
            const release = server.holdNextStream()
            try {
                if (oldSurface === 'Panel') await translate(panel)
                else { await selectElementText(page, '#word'); await trigger(page).click() }
                const oldResult = oldSurface === 'Panel' ? panel.locator('.translation-result') : card(page).locator('.ai-card__text')
                await expect(oldResult).toHaveText('敏捷')
                await configureProvider({ protocol: 'gemini-generate-content', dialect: 'standard', apiKey: 'sk-gemini-null' })
                if (oldSurface === 'Panel') {
                    await selectElementText(page, '#word'); await trigger(page).click()
                    await expect(card(page)).toHaveAttribute('data-status', 'failed')
                    await expect(card(page).locator('[data-code="PROVIDER_UNAVAILABLE"]')).toBeVisible()
                } else {
                    await translate(panel, 'A new strict request.')
                    await expect(panel.locator('main')).toHaveAttribute('data-status', 'failed')
                    await expect(panel.getByRole('alert')).toHaveAttribute('data-code', 'PROVIDER_UNAVAILABLE')
                }
                release()
                const oldOwner = oldSurface === 'Panel' ? panel.locator('main') : card(page)
                await expect(oldOwner).toHaveAttribute('data-status', 'completed')
                await expect(oldResult).toHaveText(RESULT)
                expect(server.requests).toHaveLength(2)
                const stored = await rows(panel)
                expect(stored.history).toHaveLength(1)
                expect(stored.history[0]).toMatchObject({ result: RESULT, surface: oldSurface === 'Panel' ? 'workbench' : 'quick' })
                expect(stored.vocabulary).toEqual([])
            } finally { release() }
        })
    }
})
