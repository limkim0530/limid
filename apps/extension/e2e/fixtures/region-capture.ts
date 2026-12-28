import type { Frame, Page, Worker } from '@playwright/test'
import { expect } from './extension'

/**
 * Drives the area recognition overlay. Playwright cannot press global shortcuts or click native context menus, so the
 * e2e build's command and menu hooks start a capture, exactly as in context-menu.spec.ts.
 */
export interface E2EHooks {
    contextMenuClick: (info: unknown, tab: unknown) => Promise<void> | undefined
    command: (command: string, tab: unknown) => Promise<void> | undefined
}

export const host = (page: Page) => page.locator('limid-region')

/**
 * Leaves the overlay with Esc. The key removes the frame that handles it, and Chromium then sometimes never answers the
 * automation call (4 of 48 runs), so this waits for the overlay to go instead of the call.
 */
export async function leaveWithEscape(page: Page): Promise<void> {
    void page.keyboard.press('Escape').catch(() => undefined)
    await expect(host(page)).toHaveCount(0)
}

/** Waits until the page has presented its current DOM, so the next screenshot shows it. */
export const painted = (page: Page): Promise<void> => page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))

/** Large black words on white, plus a control that holds focus before the capture starts. */
export async function preparePage(page: Page): Promise<{ x: number; y: number; width: number; height: number }> {
    await page.bringToFront()
    await page.evaluate(() => {
        document.body.style.cssText = 'margin:0;background:white'
        document.body.innerHTML = '<input id="before" aria-label="Before"><p id="words" style="position:absolute;left:60px;top:120px;margin:0;color:black;font:64px Arial">HELLO WORLD</p>'
    })
    await page.locator('#before').focus()
    await painted(page)
    return (await page.locator('#words').boundingBox())!
}

export async function startCommand(worker: Worker, page: Page): Promise<void> {
    await page.bringToFront()
    await worker.evaluate(async (url) => {
        const tab = (await chrome.tabs.query({})).find(candidate => candidate.url === url)
        await (globalThis as unknown as { __limidE2E: E2EHooks }).__limidE2E.command('capture-region', tab)
    }, page.url())
}

export async function overlayFrame(page: Page, extensionId: string): Promise<Frame> {
    const isOverlay = (frame: Frame): boolean => frame.url().startsWith(`chrome-extension://${extensionId}/region-capture.html#`)
    await expect.poll(() => page.frames().some(isOverlay)).toBe(true)
    const frame = page.frames().find(isOverlay)!
    await expect(frame.locator('canvas.region-capture')).toBeVisible()
    // Wait until the browser compositor routes pointer input to the cross-origin overlay frame;
    // DOM visibility in the child renderer can precede its first composited hit-test surface.
    await frame.evaluate(() => {
        const state = globalThis as unknown as { __limidOverlayHit?: boolean }
        state.__limidOverlayHit = false
        window.addEventListener('pointermove', () => { state.__limidOverlayHit = true }, { once: true, capture: true })
    })
    let step = 0
    await expect.poll(async () => {
        step += 1
        await page.mouse.move(step % 2 === 0 ? 1 : 2, 1)
        return frame.evaluate(() => Boolean((globalThis as unknown as { __limidOverlayHit?: boolean }).__limidOverlayHit))
    }).toBe(true)
    return frame
}

export async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }): Promise<void> {
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move(to.x, to.y, { steps: 4 })
    await page.mouse.up()
}

/**
 * Draws a box with a 16 px margin around the words where the frozen picture shows them. Without emulation the
 * picture matches the viewport; Playwright keeps emulating its fixed viewport after a native side panel narrows
 * the real tab, and the overlay then stretches the smaller capture over that viewport.
 */
export async function drawAround(page: Page, frame: Frame, words: { x: number; y: number; width: number; height: number }): Promise<void> {
    const scale = await frame.evaluate(() => {
        const canvas = document.querySelector('canvas')!
        return { x: innerWidth * devicePixelRatio / canvas.width, y: innerHeight * devicePixelRatio / canvas.height }
    })
    await drag(page, { x: (words.x - 16) * scale.x, y: (words.y - 16) * scale.y }, { x: (words.x + words.width + 16) * scale.x, y: (words.y + words.height + 16) * scale.y })
}
