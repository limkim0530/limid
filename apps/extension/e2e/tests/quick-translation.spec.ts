import { card, expect, expectFreshWorker, selectElementText, stopExtensionWorker, test, trigger, retryTranslation } from '../fixtures/extension'
import { timerClock } from '../fixtures/timer-clock'

test.describe('quick translation slice', () => {
    test('selection shows the trigger and does not alter page styles', async ({ openFixturePage }) => {
        const page = await openFixturePage()
        const before = await page.locator('#para').evaluate((el) => JSON.stringify(getComputedStyle(el)))
        await selectElementText(page, '#para')
        await expect(trigger(page)).toBeVisible()
        const after = await page.locator('#para').evaluate((el) => JSON.stringify(getComputedStyle(el)))
        expect(after).toBe(before)
        // Trigger sits near the selection, inside the viewport.
        const box = await trigger(page).boundingBox()
        expect(box).not.toBeNull()
        const viewport = page.viewportSize()
        expect(box!.x).toBeGreaterThanOrEqual(0)
        expect(box!.y).toBeGreaterThanOrEqual(0)
        expect(box!.x + box!.width).toBeLessThanOrEqual(viewport!.width)
    })

    test('ignored subtree does not show the trigger', async ({ openFixturePage, extensionId }) => {
        const page = await openFixturePage()
        const clock = await timerClock(page, extensionId, { delays: [0, 150], frames: true })
        await selectElementText(page, '#ignored')
        await clock.runFor(300)
        await expect(trigger(page)).toHaveCount(0)
        await clock.dispose()
    })

    test('unconfigured provider shows CONFIG_INVALID without any network request', async ({ openFixturePage, clearSettings, server }) => {
        await clearSettings()
        const page = await openFixturePage()
        await selectElementText(page, '#para')
        await trigger(page).click()
        await expect(card(page)).toBeVisible()
        await expect(card(page).locator('.ai-card__error')).toContainText('Setup required')
        await expect(card(page).getByRole('button', { name: 'Open settings' })).toBeVisible()
        expect(server.requests.length).toBe(0)
    })

    test('happy path streams deltas and completes', async ({ openFixturePage, configureProvider, server }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const page = await openFixturePage()
        await selectElementText(page, '#para')
        const release = server.holdNextStream()
        await trigger(page).click()
        await expect(card(page)).toBeVisible()
        await expect(card(page)).toHaveAttribute('data-status', 'streaming')
        await expect(card(page).locator('.ai-card__text')).toContainText('敏捷')
        release()
        await expect(card(page)).toHaveAttribute('data-status', 'completed', { timeout: 15_000 })
        await expect(card(page).locator('.ai-card__text')).toHaveText('敏捷的棕色狐狸跳过了懒狗。')
        expect(server.requests.length).toBe(1)
        const body = server.requests[0]!.body as Record<string, unknown>
        expect(body.model).toBe('gpt-4o-mini')
        expect(body.stream).toBe(true)
        expect(body).not.toHaveProperty('reasoning_effort')
        expect(body).not.toHaveProperty('temperature')
        // The API key never reaches the page.
        const html = await page.content()
        expect(html).not.toContain('sk-ok')
    })

    test('stop cancels the request and the server observes the abort', async ({ openFixturePage, configureProvider, server }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const page = await openFixturePage()
        await selectElementText(page, '#para')
        server.holdNextStream()
        await trigger(page).click()
        await expect(card(page).locator('.ai-card__text')).toContainText('敏捷')
        await card(page).getByRole('button', { name: 'Stop' }).click()
        await expect(card(page)).toHaveAttribute('data-status', 'cancelled')
        await expect.poll(() => server.requests[0]?.aborted, { timeout: 5_000 }).toBe(true)
    })

    test('closing the card aborts an in-flight request', async ({ openFixturePage, configureProvider, server }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const page = await openFixturePage()
        await selectElementText(page, '#para')
        server.holdNextStream()
        await trigger(page).click()
        await expect(card(page).locator('.ai-card__text')).toContainText('敏捷')
        await card(page).locator('.ai-card__header').getByRole('button', { name: 'Close' }).click()
        await expect(card(page)).toHaveCount(0)
        await expect.poll(() => server.requests[0]?.aborted, { timeout: 5_000 }).toBe(true)
    })

    test('401 shows an actionable error and retry issues a new request', async ({ openFixturePage, configureProvider, server }) => {
        await configureProvider({ apiKey: 'sk-401' })
        const page = await openFixturePage()
        await selectElementText(page, '#para')
        await trigger(page).click()
        await expect(card(page).locator('.ai-card__error')).toContainText('Invalid API key')
        await retryTranslation(card(page))
        await expect.poll(() => server.requests.length).toBe(2)
    })

    test('429 and 5xx map to stable errors', async ({ openFixturePage, configureProvider }) => {
        await configureProvider({ apiKey: 'sk-429' })
        let page = await openFixturePage()
        await selectElementText(page, '#para')
        await trigger(page).click()
        await expect(card(page).locator('.ai-card__error')).toContainText('Rate limited')
        await page.close()

        await configureProvider({ apiKey: 'sk-500' })
        page = await openFixturePage()
        await selectElementText(page, '#para')
        await trigger(page).click()
        await expect(card(page).locator('.ai-card__error')).toContainText('Provider unavailable')
    })

    test('interrupted stream is reported as such', async ({ openFixturePage, configureProvider }) => {
        await configureProvider({ apiKey: 'sk-cut' })
        const page = await openFixturePage()
        await selectElementText(page, '#para')
        await trigger(page).click()
        await expect(card(page).locator('.ai-card__error')).toContainText('Connection interrupted')
    })

    test('quick UI keeps its own size on a page with a huge root font size', async ({ openFixturePage, configureProvider }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const normal = await openFixturePage('basic')
        await selectElementText(normal, '#para')
        await trigger(normal).click()
        await expect(card(normal)).toBeVisible()
        const normalFont = await card(normal).evaluate((el) => getComputedStyle(el).fontSize)
        const normalWidth = (await card(normal).boundingBox())!.width

        const big = await openFixturePage('big-rem')
        await selectElementText(big, '#para')
        await trigger(big).click()
        await expect(card(big)).toBeVisible()
        const bigFont = await card(big).evaluate((el) => getComputedStyle(el).fontSize)
        const bigWidth = (await card(big).boundingBox())!.width
        expect(bigFont).toBe(normalFont)
        expect(Math.abs(bigWidth - normalWidth)).toBeLessThan(2)
    })

    test('translation still works after the service worker is stopped', async ({ openFixturePage, configureProvider, serviceWorker, context }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const page = await openFixturePage()
        await stopExtensionWorker(context, serviceWorker, page)
        await selectElementText(page, '#para')
        await trigger(page).click()
        await expect(card(page)).toHaveAttribute('data-status', 'completed', { timeout: 15_000 })
        await expectFreshWorker(context, serviceWorker)
    })

    test('opening the card removes the trigger for good; clicks inside the card do not bring it back', async ({ openFixturePage, configureProvider, extensionId }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const page = await openFixturePage()
        await selectElementText(page, '#para')
        await expect(trigger(page)).toBeVisible()
        const clock = await timerClock(page, extensionId, { delays: [0, 150], frames: true })
        await trigger(page).click()
        await clock.runFor(0)
        await expect(card(page)).toBeVisible()
        // The trigger's own pointerup used to re-mount it a tick later; give that tick time to pass.
        await clock.runFor(300)
        await expect(trigger(page)).toHaveCount(0)
        await expect(card(page)).toHaveAttribute('data-status', 'completed', { timeout: 15_000 })
        await card(page).getByRole('button', { name: 'Copy', exact: true }).click()
        await expect(card(page).getByRole('button', { name: 'Copied', exact: true })).toBeVisible()
        await clock.runFor(300)
        await expect(trigger(page)).toHaveCount(0)
        await card(page).locator('.ai-card__header').getByRole('button', { name: 'Close' }).click()
        await expect(card(page)).toHaveCount(0)
        await clock.dispose()
        // Collapse the old selection first; dragging over selected text would start a text drag instead.
        await page.mouse.click(5, 5)
        await expect.poll(() => page.evaluate(() => document.getSelection()?.isCollapsed ?? true)).toBe(true)
        await selectElementText(page, '#para')
        await expect(trigger(page)).toBeVisible()
    })
})
