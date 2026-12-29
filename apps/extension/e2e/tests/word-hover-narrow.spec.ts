import { card, expect, test } from '../fixtures/extension'
import { chooseQuickSource } from '../fixtures/navigation'
import { configureWordHover, openWordPanel, quickWordResult, wordPoint, wordPopup } from '../fixtures/word-hover'
import { wordRequest } from '../fixtures/word-hover-server'
import { timerClock } from '../fixtures/timer-clock'

test.describe('narrow large-font word controls', () => {
    for (const surface of ['Panel', 'Quick'] as const) test(`${surface} dark Chinese popup wraps a 100-code-point word and ignores touch on words`, async ({ configureProvider, context, extensionId, openFixturePage, server }, testInfo) => {
        await configureProvider({ apiKey: 'sk-hover-long-word', language: 'zh-CN', theme: 'dark', fontSize: 'large', quickCard: { layout: 'compact', startPinned: true } })
        await configureWordHover(context, extensionId)
        const page = surface === 'Panel' ? await openWordPanel(context, extensionId) : await openFixturePage('card')
        await page.setViewportSize({ width: 320, height: 720 })
        if (surface === 'Panel') {
            await page.getByRole('textbox', { name: '原文' }).fill('Original passage with a long word.')
            await page.locator('.run-bar > button.primary').click(); await expect(page.locator('main')).toHaveAttribute('data-status', 'completed')
        } else { await chooseQuickSource(page, '#para'); await expect(card(page)).toHaveAttribute('data-status', 'completed') }
        const result = surface === 'Panel' ? page.locator('.translation-result') : quickWordResult(page), term = 'q'.repeat(100)
        const leaf = result.locator('[data-ai-word-text]').first()
        await leaf.evaluate(node => {
            node.style.position = 'relative'
            const { top } = node.getBoundingClientRect()
            node.style.top = `${Math.ceil(top) - top + 0.375}px`
        })
        const point = await wordPoint(result, term)
        expect(await leaf.evaluate(node => node.getBoundingClientRect().top % 1)).toBe(0.375)
        await page.mouse.move(point.x, point.y); await expect(wordPopup(page)).toContainText('AI 简明释义'); await expect(wordPopup(page)).toContainText('attentive and thoughtful')
        const geometry = await wordPopup(page).evaluate(element => {
            const rect = element.getBoundingClientRect(), title = element.querySelector('h3')!
            const buttons = [...element.querySelectorAll('button:not([hidden])')].map(button => {
                const box = button.getBoundingClientRect()
                const tree = element.getRootNode() as Document | ShadowRoot
                return box.left >= rect.left && box.right <= rect.right && box.top >= rect.top && box.bottom <= rect.bottom
                    && button.contains(tree.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
            })
            return { buttons, x: rect.left, y: rect.top, right: rect.right, bottom: rect.bottom, width: document.documentElement.clientWidth, height: document.documentElement.clientHeight, overflow: element.scrollWidth > element.clientWidth, titleHeight: title.getBoundingClientRect().height, fontSize: getComputedStyle(element).fontSize, background: getComputedStyle(element).backgroundColor }
        })
        expect(geometry.buttons).toEqual([true, true, true, true])
        expect(geometry.x).toBeGreaterThanOrEqual(8); expect(geometry.y).toBeGreaterThanOrEqual(8); expect(geometry.right).toBeLessThanOrEqual(geometry.width - 8); expect(geometry.bottom).toBeLessThanOrEqual(geometry.height - 8); expect(geometry.overflow).toBe(false)
        expect(geometry.fontSize).toBe('17.5px'); expect(geometry.titleHeight).toBeGreaterThan(40); expect(geometry.background).not.toBe('rgb(255, 255, 255)')
        await page.screenshot({ path: testInfo.outputPath('word-narrow.png') })
        await page.keyboard.press('Escape')
        const clock = await timerClock(page, extensionId, { delays: [300, 180], frames: true })
        const cdp = await context.newCDPSession(page)
        const touch = async (x: number, y: number): Promise<void> => { await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] }); await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }) }
        try {
            await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 })
            await touch(point.x, point.y); await clock.runFor(400); expect(server.requests).toHaveLength(2); await expect(wordPopup(page)).toHaveCount(0)
            await expect(page.getByRole('button', { name: '查词', exact: true })).toHaveCount(0)
            await page.mouse.move(point.x + 1, point.y); await clock.runFor(300)
            await expect(wordPopup(page)).toContainText('attentive and thoughtful')
            await wordPopup(page).getByRole('button', { name: '查看完整释义', exact: true }).click()
            await expect(surface === 'Panel' ? page.locator('main') : card(page)).toHaveAttribute('data-status', 'completed')
            await expect(result.locator('.dictionary-term')).toHaveText(term)
            await expect(result.locator('.dictionary-definition')).toHaveText('noun A useful expression.')
            await expect(result).toContainText('A synthetic test definition.')
            expect(server.requests.map(wordRequest)).toEqual([{ mode: 'ordinary' }, { mode: 'preview', term }, { mode: 'details', term }])
        } finally { await clock.dispose(); await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false }); await cdp.detach() }
    })
})
