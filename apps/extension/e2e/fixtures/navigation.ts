import type { Locator, Page } from '@playwright/test'
import { card, expect, selectControlText, trigger, waitForKernelReady } from './extension'

async function ready(page: Page): Promise<void> {
    const context = page.context()
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker')
    const extensionId = worker.url().split('/')[2]
    if (!extensionId) throw new Error('The navigation Profile has no extension Worker')
    await waitForKernelReady(page, extensionId)
}

/** Wait for the actual activation, not the previous Root's still-visible terminal status. */
async function activateSelection(page: Page): Promise<void> {
    const bodies = card(page).locator('.ai-card__body')
    const previous = await bodies.count() ? await bodies.elementHandle() : null
    try {
        await expect(trigger(page)).toBeVisible()
        await trigger(page).click()
        await expect(card(page)).toBeVisible()
        if (previous) await expect.poll(() => previous.evaluate(node => node.isConnected)).toBe(false)
    } finally { await previous?.dispose() }
}

export async function chooseQuickSource(page: Page, selector: string): Promise<void> {
    await ready(page)
    await page.evaluate(() => document.getSelection()?.removeAllRanges())
    await page.locator(selector).click({ clickCount: 3 })
    await activateSelection(page)
}

export async function chooseQuickControlSource(page: Page, selector: string, start: number, end: number): Promise<void> {
    await ready(page)
    await selectControlText(page, selector, start, end)
    await activateSelection(page)
}

export interface NativeNavigationEvent { type: string; button: number; trusted: boolean; cancelable: boolean; prevented: boolean; inside: boolean }
export async function recordNavigationEvents(page: Page): Promise<void> {
    await page.evaluate(() => {
        const scope = globalThis as typeof globalThis & { __limidE2ENavigationEvents: NativeNavigationEvent[] }
        scope.__limidE2ENavigationEvents = []
        for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'auxclick']) document.addEventListener(type, event => {
            const mouse = event as MouseEvent
            if (mouse.button !== 3 && mouse.button !== 4) return
            const inside = event.composedPath().some(node => node instanceof Element && node.matches('limid-quick-ui, .workspace-content, .workbench-navigation'))
            queueMicrotask(() => { scope.__limidE2ENavigationEvents.push({ type, button: mouse.button, trusted: event.isTrusted, cancelable: event.cancelable, prevented: event.defaultPrevented, inside }) })
        }, true)
    })
}
export const navigationEvents = (page: Page): Promise<NativeNavigationEvent[]> => page.evaluate(() => (globalThis as typeof globalThis & { __limidE2ENavigationEvents: NativeNavigationEvent[] }).__limidE2ENavigationEvents)

/** Chromium's actual back/forward mouse sequence, not a synthetic DOM auxclick. */
export async function sideButton(page: Page, target: Locator | { x: number; y: number }, button: 3 | 4, release?: { x: number; y: number }): Promise<void> {
    if ('scrollIntoViewIfNeeded' in target) await target.scrollIntoViewIfNeeded()
    const box = 'boundingBox' in target ? await target.boundingBox() : undefined
    const point = 'boundingBox' in target ? box ? { x: box.x + Math.min(20, box.width / 2), y: box.y + Math.min(12, box.height / 2) } : undefined : target
    if (!point) throw new Error('The side-button target is not laid out.')
    const cdp = await page.context().newCDPSession(page)
    try {
        await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: button === 3 ? 'back' : 'forward', buttons: button === 3 ? 8 : 16, clickCount: 1 })
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...(release ?? point), button: button === 3 ? 'back' : 'forward', buttons: 0, clickCount: 1 })
    } finally { await cdp.detach() }
}
