import { card, dragSelectInControl, expect, resizeViewport, selectedControlText, selectElementText, trigger } from '../fixtures/extension'
import { test } from '../fixtures/frame-test'
import { frameCard, frameTrigger, waitForFrameKernelReady } from '../fixtures/frame-context'
import { dragTriggerText, expectTriggerBounds, paintSelectionPage, triggerGeometry, waitForPositionedTrigger } from '../fixtures/selection-trigger-gesture'
import { TRIGGER_TEXT } from '../fixtures/selection-trigger-page'

test.describe('fixed selection trigger', () => {
    for (const reverse of [false, true]) {
        test(`places a real ${reverse ? 'reverse' : 'forward'} multiline drag beside release and translates only that selection`, async ({ configureProvider, openFixturePage, server }, info) => {
            await configureProvider({ apiKey: 'sk-ok', language: 'en', theme: 'light' })
            const page = await openFixturePage('selection-trigger'), frame = page.mainFrame()
            const selection = await dragTriggerText(page, frame, reverse)
            await waitForPositionedTrigger(frame)
            const before = await triggerGeometry(frame)
            expectTriggerBounds(before)
            expect(Math.abs(before.x - selection.release.x)).toBeLessThan(1)
            expect(Math.abs(before.y - selection.release.y - 7)).toBeLessThan(1)
            if (reverse) expect(selection.source.top - selection.release.y).toBeGreaterThan(20)
            else expect(selection.release.x - selection.source.right).toBeGreaterThan(30)
            await page.mouse.move(8, 8)
            await paintSelectionPage(page)
            expect(await triggerGeometry(frame)).toMatchObject({ x: before.x, y: before.y })
            const target = await trigger(page).boundingBox()
            await page.mouse.move(target!.x + target!.width / 2, target!.y + target!.height / 2)
            await paintSelectionPage(page)
            const hovered = await triggerGeometry(frame)
            expect(hovered).toMatchObject({ x: before.x, y: before.y, cursor: 'pointer' })
            expectTriggerBounds(hovered, 0)
            await page.screenshot({ path: info.outputPath('release-trigger.png') })
            await trigger(page).click()
            await expect(card(page)).toHaveAttribute('data-status', 'completed')
            expect(server.requests).toHaveLength(1)
            expect(JSON.stringify(server.requests[0]!.body)).toContain(TRIGGER_TEXT.replaceAll('\n', '\\n'))
            await expect(trigger(page)).toHaveCount(0)
            if (reverse) expect((await card(page).boundingBox())!.y).toBeGreaterThan(selection.release.y + 30)
        })
    }

    for (const fontSize of ['default', 'large'] as const) for (const edge of ['left', 'right', 'top', 'bottom'] as const) {
        test(`keeps the ${fontSize} trigger and hover reachable at the ${edge} edge of a scrolling 320px viewport`, async ({ configureProvider, openFixturePage, server }) => {
            await configureProvider({ apiKey: 'sk-ok', language: fontSize === 'large' ? 'zh-CN' : 'en', theme: fontSize === 'large' ? 'dark' : 'light', fontSize })
            const page = await openFixturePage('selection-trigger')
            await resizeViewport(page, { width: 320, height: 480 })
            const frame = page.mainFrame()
            const release = await frame.locator('#edge').evaluate((element, edge) => {
                const viewport = { width: document.documentElement.clientWidth, height: document.documentElement.clientHeight }
                element.textContent = 'edge'
                document.body.replaceChildren(element)
                const left = edge === 'right' ? viewport.width - 52.5 : edge === 'left' ? .25 : 8.25
                Object.assign((element as HTMLElement).style, { left: `${left}px`, width: `${viewport.width - left}px`, height: '28.5px',
                    top: edge === 'bottom' ? `${viewport.height - 28.5}px` : edge === 'top' ? '0.25px' : '120.5px' })
                const rect = element.getBoundingClientRect()
                const range = document.createRange()
                range.selectNodeContents(element)
                const text = range.getBoundingClientRect()
                return { x: edge === 'left' ? .25 : edge === 'right' ? viewport.width - .25 : edge === 'top' ? text.left + .25 : text.right + 4,
                    y: edge === 'top' ? .25 : edge === 'bottom' ? viewport.height - .25 : rect.top + rect.height / 2 }
            }, edge)
            await dragTriggerText(page, frame, edge === 'left' || edge === 'top', '#edge', release)
            await waitForPositionedTrigger(frame)
            const before = await triggerGeometry(frame)
            expectTriggerBounds(before)
            expect(before.border.width).toBe(fontSize === 'large' ? 32 : 28)
            const box = await trigger(page).boundingBox()
            await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2)
            await paintSelectionPage(page)
            expectTriggerBounds(await triggerGeometry(frame), 0)
            await trigger(page).click()
            await expect(card(page)).toHaveAttribute('data-status', 'completed')
            expect(server.requests).toHaveLength(1)
            expect(JSON.stringify(server.requests[0]!.body)).toContain('edge')
        })
    }

    test('keeps fractional selection and button bounds at native 125% page zoom', async ({ configureProvider, openFixturePage, serviceWorker }) => {
        await configureProvider({ apiKey: 'sk-ok', language: 'en', fontSize: 'large' })
        const page = await openFixturePage('selection-trigger')
        await resizeViewport(page, { width: 320, height: 480 })
        await serviceWorker.evaluate(async url => {
            const tab = (await chrome.tabs.query({})).find(tab => tab.url === url)
            if (tab?.id === undefined) throw new Error('Expected the zoom target tab')
            await chrome.tabs.setZoom(tab.id, 1.25)
        }, page.url())
        await expect.poll(() => page.evaluate(() => innerWidth)).toBeLessThan(320)
        await paintSelectionPage(page)
        await dragTriggerText(page, page.mainFrame(), true)
        await waitForPositionedTrigger(page.mainFrame())
        expectTriggerBounds(await triggerGeometry(page.mainFrame()))
    })

    test('uses page source geometry for Shift+Arrow instead of a previous release', async ({ configureProvider, openFixturePage }) => {
        await configureProvider({ apiKey: 'sk-ok', language: 'en' })
        const page = await openFixturePage('selection-trigger'), frame = page.mainFrame()
        await dragTriggerText(page, frame, true)
        await waitForPositionedTrigger(frame)
        await page.keyboard.press('Shift+ArrowRight')
        await expect.poll(() => page.evaluate(() => document.getSelection()?.toString())).not.toBe(TRIGGER_TEXT)
        const source = await page.evaluate(() => {
            const rect = [...document.getSelection()!.getRangeAt(0).getClientRects()].filter(rect => rect.width > 0 || rect.height > 0).at(-1)!
            return { right: rect.right, bottom: rect.bottom }
        })
        await expect.poll(async () => (await triggerGeometry(frame)).x).toBeCloseTo(source.right - 28, 1)
        expect((await triggerGeometry(frame)).y).toBeCloseTo(source.bottom + 6, 1)
    })

    test('preserves real control drag, keyboard control fallback, writeback and the input-controls switch', async ({ configureProvider, openFixturePage, server }) => {
        await configureProvider({ apiKey: 'sk-ok', language: 'en' })
        const page = await openFixturePage('selection-trigger'), frame = page.mainFrame()
        const release = await dragSelectInControl(page, '#ta', 12, 94), text = await selectedControlText(page, '#ta')
        await waitForPositionedTrigger(frame)
        const geometry = await triggerGeometry(frame)
        expect(Math.abs(geometry.x - release.x)).toBeLessThan(1)
        expect(Math.abs(geometry.y - release.y - 7)).toBeLessThan(1)
        await trigger(page).click()
        await expect(card(page)).toHaveAttribute('data-status', 'completed')
        expect(JSON.stringify(server.requests[0]!.body)).toContain(text)
        await card(page).getByRole('button', { name: 'Write at cursor', exact: true }).click()
        await expect(card(page)).toHaveCount(0)
        await expect(page.locator('#ta')).toHaveValue(/敏捷的棕色狐狸/)
        await page.locator('#in').click()
        await page.keyboard.press('Home'); await page.keyboard.press('Shift+End')
        await waitForPositionedTrigger(frame)
        const bounds = await page.locator('#in').evaluate(element => ({ right: element.getBoundingClientRect().right, bottom: element.getBoundingClientRect().bottom }))
        await expect.poll(async () => (await triggerGeometry(frame)).x).toBeCloseTo(bounds.right - 28, 1)
        expect((await triggerGeometry(frame)).y).toBeCloseTo(bounds.bottom + 6, 1)
        await configureProvider({ apiKey: 'sk-ok', language: 'en', inputControls: false })
        await expect(trigger(page)).toHaveCount(0)
        await dragSelectInControl(page, '#ta', 12, 94)
        await paintSelectionPage(page)
        await expect(trigger(page)).toHaveCount(0)
        expect(server.requests).toHaveLength(1)
    })

    for (const [name, label] of [['same', 'Same'], ['cross', 'Cross'], ['blank', 'Blank']] as const) {
        test(`uses only ${name} frame release coordinates and clears on frame scroll`, async ({ configureProvider, framePage, extensionId, server }, info) => {
            await configureProvider({ apiKey: 'sk-ok', language: 'en' })
            const page = await framePage.open(), frame = framePage.frame(page, name)
            await waitForFrameKernelReady(page, frame, extensionId)
            await frame.locator('body').evaluate(body => { body.style.minHeight = '1200px' })
            const selection = await dragTriggerText(page, frame, true)
            await waitForPositionedTrigger(frame)
            const geometry = await triggerGeometry(frame)
            await info.attach('frame-release-geometry', { body: JSON.stringify({ selection, geometry }), contentType: 'application/json' })
            expect(Math.abs(geometry.x - selection.release.x)).toBeLessThan(1)
            expect(Math.abs(geometry.y - selection.release.y - 7)).toBeLessThan(1)
            expectTriggerBounds(geometry)
            await frame.evaluate(() => scrollBy(0, 40))
            await expect(frameTrigger(frame)).toHaveCount(0)
            await dragTriggerText(page, frame, true)
            await waitForPositionedTrigger(frame)
            await frameTrigger(frame).click()
            await expect(frameCard(frame)).toHaveAttribute('data-status', 'completed')
            expect(JSON.stringify(server.requests[0]!.body)).toContain(label + ' selected text.')
            await frame.evaluate(() => scrollBy(0, 40))
            await expect(frameCard(frame)).toHaveCount(1)
            expect(server.requests).toHaveLength(1)
            for (const other of page.frames().filter(other => other !== frame)) await expect(frameTrigger(other)).toHaveCount(0)
        })
    }

    test('preserves password and ignore restrictions while a new auto-open selection skips the trigger', async ({ configureProvider, openFixturePage, server }) => {
        await configureProvider({ apiKey: 'sk-ok', language: 'en' })
        const page = await openFixturePage('selection-trigger')
        await selectElementText(page, '#ignored')
        await paintSelectionPage(page)
        await expect(trigger(page)).toHaveCount(0)
        await dragSelectInControl(page, '#pw', 8, 80)
        await paintSelectionPage(page)
        await expect(trigger(page)).toHaveCount(0)
        await configureProvider({ apiKey: 'sk-ok', language: 'en', autoOpen: true })
        await dragTriggerText(page, page.mainFrame(), true)
        await expect(card(page)).toHaveAttribute('data-status', 'completed')
        await expect(trigger(page)).toHaveCount(0)
        expect(server.requests).toHaveLength(1)
    })
})
