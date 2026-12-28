import type { Locator, Page } from '@playwright/test'
import { card, expect } from './extension'

export { QUICK_CONTEXT_SOURCE } from './quick-contextual-page'

export const quickOriginal = (page: Page) => card(page).locator('.ai-card__lookup textarea')
export const quickLookupButton = (page: Page) => card(page).locator('.lookup-submit')

/** Real keyboard selection in the readonly textarea. ASCII ranges are independent of soft wrapping. */
export async function selectQuickOriginal(page: Page, start: number, end: number): Promise<void> {
    const field = quickOriginal(page)
    await page.bringToFront(); await field.scrollIntoViewIfNeeded(); await field.focus(); await page.keyboard.press('Control+Home')
    for (let index = 0; index < start; index++) await page.keyboard.press('ArrowRight')
    for (let index = start; index < end; index++) await page.keyboard.press('Shift+ArrowRight')
}

/** Measure the first line only; selection itself is Chromium's native word double click. */
export async function mouseSelectQuickWord(page: Page): Promise<void> {
    const field = quickOriginal(page)
    await field.scrollIntoViewIfNeeded()
    const point = await field.evaluate(element => {
        const box = element.getBoundingClientRect(), style = getComputedStyle(element)
        const canvas = document.createElement('canvas'), measurement = canvas.getContext('2d')!
        measurement.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
        return { x: box.x + Number.parseFloat(style.borderLeftWidth) + Number.parseFloat(style.paddingLeft) + measurement.measureText('The ').width + measurement.measureText('bank').width / 2,
            y: box.y + Number.parseFloat(style.borderTopWidth) + Number.parseFloat(style.paddingTop) + Number.parseFloat(style.lineHeight) / 2 }
    })
    await page.mouse.click(point.x, point.y, { clickCount: 2 })
    await expect(quickLookupButton(page)).toBeEnabled()
    expect(await field.evaluate(element => { const field = element as HTMLTextAreaElement; return field.value.slice(field.selectionStart, field.selectionEnd).trim() })).toBe('bank')
}

/** Wait for the actual new Root before considering its terminal status. */
export async function clickQuickBranch(page: Page, button: Locator): Promise<void> {
    const body = await card(page).locator('.ai-card__body').elementHandle()
    try { await button.click(); await expect.poll(() => body.evaluate(element => element.isConnected)).toBe(false) }
    finally { await body?.dispose() }
}

export async function quickLookupWorld(page: Page, extensionId: string) {
    const inspector = await page.context().newCDPSession(page), worlds = new Set<number>()
    inspector.on('Runtime.executionContextCreated', event => worlds.add(event.context.id))
    await inspector.send('Runtime.enable')
    let contextId: number | undefined
    await expect.poll(async () => {
        for (const id of worlds) {
            const result = await inspector.send('Runtime.evaluate', { contextId: id, expression: 'globalThis.chrome?.runtime?.id', returnByValue: true })
            if (result.result.value === extensionId) { contextId = id; return true }
        }
        return false
    }).toBe(true)
    return { async evaluate<T>(expression: string): Promise<T> {
        const result = await inspector.send('Runtime.evaluate', { contextId: contextId!, expression, returnByValue: true, awaitPromise: true })
        if (result.exceptionDetails) throw new Error('Quick isolated world evaluation failed: ' + result.exceptionDetails.text)
        return result.result.value as T
    }, dispose: () => inspector.detach() }
}
