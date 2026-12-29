import type { WorkbenchSession } from '@limid/contracts'
import type { BrowserContext, Page } from '@playwright/test'
import { card, expect, test } from '../fixtures/extension'
import { chooseQuickControlSource, chooseQuickSource, navigationEvents, recordNavigationEvents, sideButton } from '../fixtures/navigation'
import { expectQuickOriginal } from '../fixtures/quick-original'

const quickResult = (page: Page) => card(page).locator('.ai-card__result')
const quickNav = (page: Page) => card(page).locator('.ai-card__navigation')
const source = (page: Page) => page.getByRole('textbox', { name: 'Original', exact: true })

async function quickCompleted(page: Page): Promise<string> {
    await expect(card(page)).toHaveAttribute('data-status', 'completed')
    return await quickResult(page).textContent() ?? ''
}
async function data(page: Page) {
    return page.evaluate(async () => {
        const history: { payload: { items: unknown[] } } = await chrome.runtime.sendMessage({ version: 1, type: 'history.list', payload: { limit: 100 } })
        const vocabulary: { payload: { items: unknown[] } } = await chrome.runtime.sendMessage({ version: 1, type: 'vocabulary.list', payload: { limit: 100 } })
        return { local: await chrome.storage.local.get(null), session: await chrome.storage.session.get(null), history: history.payload.items, vocabulary: vocabulary.payload.items }
    })
}
async function inspector(context: BrowserContext, extensionId: string): Promise<Page> {
    const page = await context.newPage()
    await page.goto(`chrome-extension://${extensionId}/options.html`)
    return page
}
async function workspace(context: BrowserContext, extensionId: string): Promise<Page> {
    const page = await inspector(context, extensionId)
    await page.goto(`chrome-extension://${extensionId}/sidepanel.html`)
    await expect(source(page)).toBeVisible()
    return page
}
async function savedSession(page: Page): Promise<WorkbenchSession | undefined> {
    return page.evaluate(async () => {
        const current = await chrome.windows.getCurrent()
        const key = `workbench.window.${current.id}`
        return (await chrome.storage.session.get(key))[key] as WorkbenchSession | undefined
    })
}
async function translate(page: Page, text: string): Promise<string> {
    await source(page).fill(text)
    await page.getByRole('button', { name: 'Translate', exact: true }).click()
    await expect(page.locator('main')).toHaveAttribute('data-status', 'completed')
    await expect(page.locator('.translation-result .ai-markdown p')).toHaveText('Result for: ' + text)
    return await page.locator('.translation-result').textContent() ?? ''
}

test.describe('native back/forward mouse gestures', () => {
    for (const layout of ['standard', 'compact'] as const) {
        test(`${layout} owns each complete Quick gesture once, after its Root changes, without navigating the host`, async ({ configureProvider, openFixturePage, context, extensionId, server }) => {
            await configureProvider({ apiKey: 'sk-session', language: 'en', quickCard: { layout, startPinned: true } })
            const storage = await inspector(context, extensionId), page = await openFixturePage('navigation-a')
            await page.getByRole('link', { name: 'Page B', exact: true }).click()
            const url = page.url(), results: string[] = []
            for (const selector of ['#a', '#b', '#c']) { await chooseQuickSource(page, selector); results.push(await quickCompleted(page)) }
            const before = await data(storage)
            await recordNavigationEvents(page)
            for (const [button, index] of [[3, 1], [3, 0], [4, 1], [4, 2]] as const) {
                await sideButton(page, quickNav(page), button)
                await expect(quickResult(page)).toHaveText(results[index]!)
                await expect(quickNav(page)).toBeFocused()
                expect(page.url()).toBe(url)
            }
            const events = await navigationEvents(page)
            for (const type of ['pointerdown', 'pointerup', 'auxclick']) {
                const matching = events.filter(event => event.type === type)
                expect(matching).toHaveLength(4)
                expect(matching.every(event => event.trusted && event.cancelable && event.prevented && event.inside)).toBe(true)
            }
            await page.keyboard.press('Control+['); await expect(quickResult(page)).toHaveText(results[1]!)
            await page.keyboard.press('Meta+]'); await expect(quickResult(page)).toHaveText(results[2]!)
            await page.keyboard.press('Control+Alt+['); await expect(quickResult(page)).toHaveText(results[2]!)
            expect(await data(storage)).toEqual(before)
            expect(server.requests).toHaveLength(3)
            const button = card(page).getByRole('button', { name: 'Back', exact: true })
            expect(await button.boundingBox()).toMatchObject({ height: expect.any(Number) })
            expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(24)
        })
    }

    test('an owned Quick press also cancels a release outside the card and does not move twice', async ({ configureProvider, openFixturePage, server }) => {
        await configureProvider({ apiKey: 'sk-session', language: 'en', quickCard: { startPinned: true } })
        const page = await openFixturePage('navigation-a')
        await page.getByRole('link', { name: 'Page B', exact: true }).click()
        await chooseQuickSource(page, '#a'); const a = await quickCompleted(page)
        await chooseQuickSource(page, '#b'); await quickCompleted(page)
        await recordNavigationEvents(page)
        await sideButton(page, quickNav(page), 3, { x: 1100, y: 620 })
        await expect(quickResult(page)).toHaveText(a)
        await expect(card(page).getByRole('button', { name: 'Back', exact: true })).toHaveCount(0)
        await expect(page).toHaveURL(/\/pages\/navigation-b$/)
        const events = await navigationEvents(page)
        expect(events.find(event => event.type === 'pointerdown')).toMatchObject({ trusted: true, prevented: true, inside: true })
        expect(events.find(event => event.type === 'pointerup')).toMatchObject({ trusted: true, prevented: true, inside: false })
        expect(events.find(event => event.type === 'auxclick')).toMatchObject({ trusted: true, prevented: true, inside: false })
        expect(server.requests).toHaveLength(2)
    })

    for (const position of ['outside', 'no-target'] as const) {
        test(`Quick ${position} leaves the actual browser back/forward history usable and pagehide discards the stack`, async ({ configureProvider, openFixturePage, server }) => {
            await configureProvider({ apiKey: 'sk-session', language: 'en', quickCard: { startPinned: true } })
            const page = await openFixturePage('navigation-a')
            await page.getByRole('link', { name: 'Page B', exact: true }).click()
            await chooseQuickSource(page, '#a'); await quickCompleted(page)
            if (position === 'outside') { await chooseQuickSource(page, '#b'); await quickCompleted(page) }
            await recordNavigationEvents(page)
            await sideButton(page, position === 'outside' ? { x: 1100, y: 620 } : card(page).locator('.ai-card__handle'), 3)
            await expect(page).toHaveURL(/\/pages\/navigation-a$/)
            await expect(card(page)).toHaveCount(0)
            await sideButton(page, { x: 1100, y: 620 }, 4)
            await expect(page).toHaveURL(/\/pages\/navigation-b$/)
            await chooseQuickSource(page, '#c'); await quickCompleted(page)
            await expect(card(page).getByRole('button', { name: 'Back', exact: true })).toHaveCount(0)
            expect(server.requests).toHaveLength(position === 'outside' ? 3 : 2)
        })
    }

    test('the readonly Quick source keeps keyboard and mouse history while cached control metadata cannot write back', async ({ configureProvider, openFixturePage, server }) => {
        await configureProvider({ apiKey: 'sk-session', language: 'en', quickCard: { startPinned: true } })
        const page = await openFixturePage('navigation-a')
        await page.getByRole('link', { name: 'Page B', exact: true }).click()
        await chooseQuickControlSource(page, '#first', 7, 22); await quickCompleted(page)
        await chooseQuickSource(page, '#b'); await quickCompleted(page)
        await card(page).getByRole('button', { name: 'Back', exact: true }).click()
        const field = card(page).locator('textarea')
        await field.focus(); await page.keyboard.press('Control+]')
        await expectQuickOriginal(card(page), 'editable phrase')
        await expect(card(page).getByRole('button', { name: 'Write at cursor', exact: true })).toHaveCount(0)
        await sideButton(page, field, 3)
        await expect(page).toHaveURL(/\/pages\/navigation-a$/)
        expect(server.requests).toHaveLength(2)
    })

    test('Panel native gestures restore one task, preserve persistent data, and save only the current window draft', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-session', language: 'en' })
        const page = await workspace(context, extensionId)
        const a = await translate(page, 'Panel task A.'), b = await translate(page, 'Panel task B.')
        await expect.poll(async () => (await savedSession(page))?.draft?.text).toBe('Panel task B.')
        const before = await data(page), nav = page.locator('.workbench-navigation'), url = page.url()
        await expect(page.getByRole('button', { name: 'Back', exact: true })).toBeEnabled()
        await recordNavigationEvents(page)
        await sideButton(page, nav, 3)
        await expect(source(page)).toHaveValue('Panel task A.'); await expect(page.locator('.translation-result')).toHaveText(a)
        await expect.poll(async () => (await savedSession(page))?.draft?.text).toBe('Panel task A.')
        const after = await data(page)
        expect({ local: after.local, history: after.history, vocabulary: after.vocabulary }).toEqual({ local: before.local, history: before.history, vocabulary: before.vocabulary })
        await sideButton(page, nav, 4)
        await expect(source(page)).toHaveValue('Panel task B.'); await expect(page.locator('.translation-result')).toHaveText(b)
        await expect(nav).toBeFocused(); expect(page.url()).toBe(url)
        const events = await navigationEvents(page)
        expect(events.filter(event => ['pointerdown', 'pointerup', 'auxclick'].includes(event.type))).toHaveLength(6)
        expect(events.filter(event => !event.trusted || !event.cancelable || !event.prevented)).toEqual([])
        expect(events.filter(event => event.type === 'pointerdown' && !event.inside)).toEqual([])
        await expect.poll(async () => (await savedSession(page))?.draft?.text).toBe('Panel task B.')
        await page.reload()
        await expect(source(page)).toHaveValue('Panel task B.')
        await expect(page.getByRole('button', { name: 'Back', exact: true })).toBeDisabled()
        expect(server.requests).toHaveLength(2)
    })

    for (const target of ['editor', 'History', 'Vocabulary'] as const) {
        test(`Panel ${target} does not consume native browser history`, async ({ configureProvider, context, extensionId, server }) => {
            await configureProvider({ apiKey: 'sk-session', language: 'en' })
            const page = await workspace(context, extensionId)
            await translate(page, 'Panel task A.'); await translate(page, 'Panel task B.')
            if (target !== 'editor') await page.getByRole('button', { name: target, exact: true }).click()
            const point = target === 'editor' ? source(page) : page.locator('.workspace-header')
            await sideButton(page, point, 3)
            await expect(page).toHaveURL(`chrome-extension://${extensionId}/options.html`)
            expect(server.requests).toHaveLength(2)
        })
    }
})
