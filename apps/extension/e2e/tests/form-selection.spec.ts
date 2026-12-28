import { openGeneralGroup } from '../fixtures/options-navigation'
import type { BrowserContext, Page } from '@playwright/test'
import { card, dragSelectInControl, expect, selectControlText, selectedControlText, selectElementText, test, trigger, triggerHost } from '../fixtures/extension'
import { expectQuickOriginal } from '../fixtures/quick-original'
import { timerClock } from '../fixtures/timer-clock'
import { waitForFramePolicyApplication } from '../fixtures/frame-context'

/**
 * Selections inside <textarea> and text-like <input>. Chrome reports the
 * document selection as collapsed while a control owns it, so every scenario
 * here goes through the control path of the kernel.
 */
const SWITCH_LABEL = 'Also detect selections inside text fields and text areas'

async function openSettings(context: BrowserContext, extensionId: string): Promise<Page> {
    const page = await context.newPage()
    await page.goto(`chrome-extension://${extensionId}/options.html`)
    await expect(page.getByRole('button', { name: 'Add provider', exact: true })).toBeVisible()
    await openGeneralGroup(page, 'selection')
    await expect(page.getByRole('checkbox', { name: SWITCH_LABEL })).toBeVisible()
    return page
}

async function saveSettings(page: Page): Promise<void> {
    const button = page.getByRole('button', { name: 'Save changes', exact: true })
    await button.click()
    await expect(button).toBeDisabled()
    await expect(page.locator('.save-state').filter({ hasText: /^Saved$/ })).toBeVisible()
}

/** See site-rules.spec.ts: collapse the old selection on the margin first, or the next drag moves text instead. */
async function clearSelection(page: Page): Promise<void> {
    await page.mouse.click(5, 5)
    await expect.poll(() => page.evaluate(() => document.getSelection()?.isCollapsed ?? true)).toBe(true)
}

const hostPosition = (page: Page): Promise<{ x: number; y: number }> =>
    triggerHost(page).evaluate((host) => ({ x: parseFloat(host.style.getPropertyValue('--limid-x')), y: parseFloat(host.style.getPropertyValue('--limid-y')) }))

const lastRequestText = (body: unknown): string => (body as { messages: { content: string }[] }).messages.at(-1)?.content ?? ''

test.describe('selections inside text controls', () => {
    test('a mouse selection in a textarea shows the trigger at the release point and translates exactly the selected slice', async ({ configureProvider, openFixturePage, server }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const page = await openFixturePage()
        const release = await dragSelectInControl(page, '#ta', 3, 70)
        await expect(trigger(page)).toBeVisible()
        const selected = await selectedControlText(page, '#ta')
        expect(selected.trim().length).toBeGreaterThan(0)
        expect(selected).not.toContain('textarea')

        // Bottom-right of where the mouse was released, allowing for the gap the positioner adds and for rounding.
        const host = await hostPosition(page)
        expect(host.x).toBeGreaterThanOrEqual(release.x - 1)
        expect(host.x).toBeLessThanOrEqual(release.x + 12)
        expect(host.y).toBeGreaterThanOrEqual(release.y)
        expect(host.y).toBeLessThanOrEqual(release.y + 20)

        await trigger(page).click()
        await expect(card(page)).toBeVisible()
        await expectQuickOriginal(card(page), selected)
        await expect(card(page)).toHaveAttribute('data-status', 'completed', { timeout: 15_000 })
        expect(server.requests).toHaveLength(1)
        const text = lastRequestText(server.requests[0]!.body)
        expect(text).toContain(selected.trim())
        expect(text).not.toContain('textarea')
    })

    test('a keyboard selection in a text input anchors the trigger to the control, and typing dismisses it', async ({ configureProvider, openFixturePage }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const page = await openFixturePage()
        await page.locator('#in').click()
        await page.keyboard.press('End')
        for (let i = 0; i < 4; i += 1) await page.keyboard.press('Shift+ArrowLeft')
        await expect(trigger(page)).toBeVisible()
        expect(await selectedControlText(page, '#in')).toBe('page')

        const control = await page.locator('#in').boundingBox()
        const box = await trigger(page).boundingBox()
        expect(control).not.toBeNull()
        expect(box).not.toBeNull()
        // Below the control, right-aligned with it.
        expect(Math.abs(box!.x + box!.width - (control!.x + control!.width))).toBeLessThanOrEqual(2)
        expect(box!.y).toBeGreaterThanOrEqual(control!.y + control!.height)
        expect(box!.y).toBeLessThanOrEqual(control!.y + control!.height + 12)

        await page.keyboard.type('x')
        await expect(trigger(page)).toHaveCount(0)
        await expect(page.locator('#in')).toHaveValue('Search the fixture x')
    })

    test('password fields never show the trigger; page selections are unaffected', async ({ configureProvider, openFixturePage, extensionId }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const page = await openFixturePage()
        const clock = await timerClock(page, extensionId, { delays: [0, 150], frames: true })
        await selectControlText(page, '#pw', 0, 7)
        expect(await selectedControlText(page, '#pw')).toBe('hunter2')
        await clock.runFor(300)
        await expect(trigger(page)).toHaveCount(0)
        await clock.dispose()

        await clearSelection(page)
        await selectElementText(page, '#para')
        await expect(trigger(page)).toBeVisible()
    })

    test('clicking elsewhere clears a textarea selection, and the next page selection uses its own release', async ({ configureProvider, openFixturePage }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const page = await openFixturePage()
        await dragSelectInControl(page, '#ta', 3, 70)
        await expect(trigger(page)).toBeVisible()
        await clearSelection(page)
        await expect(trigger(page)).toHaveCount(0)

        await selectElementText(page, '#para')
        await expect(trigger(page)).toBeVisible()
        const para = await page.locator('#para').boundingBox()
        const box = await trigger(page).boundingBox()
        expect(para).not.toBeNull()
        expect(box).not.toBeNull()
        expect(box!.y).toBeGreaterThanOrEqual(para!.y)
        expect(box!.y).toBeLessThanOrEqual(para!.y + para!.height + 12)
        expect(box!.x).toBeGreaterThanOrEqual(para!.x + para!.width - 3)
        expect(box!.x).toBeLessThanOrEqual(para!.x + para!.width + 12)
    })

    test('the Selection switch reaches an open page without a reload, both ways', async ({ configureProvider, context, extensionId, openFixturePage }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const page = await openFixturePage()
        const initialPolicy = await waitForFramePolicyApplication(page, page.mainFrame(), extensionId)
        const options = await openSettings(context, extensionId)
        const box = options.getByRole('checkbox', { name: SWITCH_LABEL })
        await expect(box).toBeChecked()
        await box.uncheck()
        await expect(options.getByText('Unsaved changes')).toBeVisible()
        await saveSettings(options)
        const disabledPolicy = await waitForFramePolicyApplication(page, page.mainFrame(), extensionId, { afterSerial: initialPolicy.serial })
        const clock = await timerClock(page, extensionId, { delays: [0, 150], frames: true })
        await dragSelectInControl(page, '#ta', 3, 70)
        expect((await selectedControlText(page, '#ta')).trim().length).toBeGreaterThan(0)
        await clock.runFor(400)
        await expect(trigger(page)).toHaveCount(0)
        await clock.dispose()
        await clearSelection(page)
        await selectElementText(page, '#para')
        await expect(trigger(page)).toBeVisible()
        await clearSelection(page)
        await expect(trigger(page)).toHaveCount(0)

        await box.check()
        await saveSettings(options)
        await waitForFramePolicyApplication(page, page.mainFrame(), extensionId, { afterSerial: disabledPolicy.serial })
        await dragSelectInControl(page, '#ta', 3, 70)
        await expect(trigger(page)).toBeVisible()
    })

    test('a stored switch applies from the first page load; page bundles carry no Selection copy', async ({ configureProvider, context, extensionId, openFixturePage }) => {
        await configureProvider({ apiKey: 'sk-ok', inputControls: false })
        const page = await openFixturePage()
        const clock = await timerClock(page, extensionId, { delays: [0, 150], frames: true })
        await dragSelectInControl(page, '#ta', 3, 70)
        await clock.runFor(400)
        await expect(trigger(page)).toHaveCount(0)
        await clock.dispose()
        await clearSelection(page)
        await selectElementText(page, '#para')
        await expect(trigger(page)).toBeVisible()

        const inspector = await context.newPage()
        for (const file of ['content-scripts/content.js', 'quick-ui.js']) {
            await inspector.goto(`chrome-extension://${extensionId}/${file}`)
            const source = await inspector.locator('body').innerText()
            expect(source.length).toBeGreaterThan(1000)
            expect(source).not.toContain('Also detect selections')
            expect(source).not.toContain('Password fields are never read')
        }
        await inspector.goto(`chrome-extension://${extensionId}/manifest.json`)
        const manifest = JSON.parse(await inspector.locator('body').innerText()) as { permissions: string[] }
        expect([...manifest.permissions].sort()).toEqual(['alarms', 'contextMenus', 'scripting', 'sidePanel', 'storage', 'webNavigation'])
    })
})
