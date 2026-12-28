import { expect, type Frame, type Page } from '@playwright/test'

export async function paintSelectionPage(page: Page): Promise<void> {
    await page.evaluate(() => new Promise<void>(resolve => { requestAnimationFrame(() => { requestAnimationFrame(() => resolve()) }) }))
}

/** Real drag; Ranges measure the text only, and never write the document selection. */
export async function dragTriggerText(page: Page, frame: Frame, reverse = false, selector = '#text', releasePoint?: { x: number; y: number }) {
    for (let owner = frame; owner.parentFrame(); owner = owner.parentFrame()!) {
        const element = await owner.frameElement()
        try { await element.scrollIntoViewIfNeeded(); await paintSelectionPage(page) }
        finally { await element.dispose() }
    }
    const target = frame.locator(selector)
    await target.scrollIntoViewIfNeeded()
    await paintSelectionPage(page)
    const geometry = async () => {
        const box = await target.boundingBox()
        if (!box) throw new Error('Missing selectable text geometry')
        const local = await target.evaluate(element => {
            const node = element.firstChild
            if (node?.nodeType !== Node.TEXT_NODE || !node.textContent) throw new Error('Expected one selectable text node')
            const first = document.createRange(), last = document.createRange(), full = document.createRange()
            first.setStart(node, 0); first.setEnd(node, 1)
            last.setStart(node, node.textContent.length - 1); last.setEnd(node, node.textContent.length)
            full.selectNodeContents(element)
            const a = first.getBoundingClientRect(), b = last.getBoundingClientRect(), bounds = element.getBoundingClientRect()
            const source = [...full.getClientRects()].filter(rect => rect.width > 0 || rect.height > 0).at(-1)!
            return { text: node.textContent, first: { x: a.left + .25, y: a.top + a.height / 2 }, last: { x: b.right + 4, y: b.top + b.height / 2 },
                bounds: { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height },
                source: { left: source.left, top: source.top, right: source.right, bottom: source.bottom, width: source.width, height: source.height } }
        })
        const toPage = (point: { x: number; y: number }) => ({ x: box.x + (point.x - local.bounds.x) * box.width / local.bounds.width,
            y: box.y + (point.y - local.bounds.y) * box.height / local.bounds.height })
        return { ...local, toPage }
    }
    const initial = await geometry(), focus = initial.toPage(initial.first)
    await page.mouse.click(focus.x, focus.y)
    await expect.poll(() => frame.evaluate(() => document.hasFocus() && document.visibilityState === 'visible')).toBe(true)
    await paintSelectionPage(page)
    const current = await geometry()
    const from = reverse ? current.last : current.first
    // The forward release is deliberately beyond the last text rect, visibly separating source and display anchors.
    const release = releasePoint ?? (reverse ? current.first : { x: current.last.x + 36, y: current.last.y })
    const start = current.toPage(from), end = current.toPage(release)
    const observed = await frame.evaluateHandle(() => {
        const result = { point: undefined as { x: number; y: number; trusted: boolean } | undefined }
        document.addEventListener('pointerup', event => { result.point = { x: event.clientX, y: event.clientY, trusted: event.isTrusted } }, { once: true, capture: true })
        return result
    })
    await page.mouse.move(start.x, start.y)
    await page.mouse.down()
    await page.mouse.move(end.x, end.y, { steps: 12 })
    await page.mouse.up()
    const actualRelease = await observed.evaluate(result => result.point)
    await observed.dispose()
    expect(actualRelease?.trusted).toBe(true)
    await expect.poll(() => frame.evaluate(() => document.getSelection()?.toString())).toBe(current.text)
    return { release: { x: actualRelease!.x, y: actualRelease!.y }, source: current.source, text: current.text }
}

export async function triggerGeometry(frame: Frame) {
    return frame.locator('limid-trigger').evaluate(host => {
        const button = host.shadowRoot!.querySelector('button')!, rect = button.getBoundingClientRect()
        return { x: parseFloat(host.style.getPropertyValue('--limid-x')), y: parseFloat(host.style.getPropertyValue('--limid-y')),
            border: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height },
            viewport: { width: document.documentElement.clientWidth, height: document.documentElement.clientHeight },
            fontSize: host.dataset.fontSize, cursor: getComputedStyle(button).cursor }
    })
}

export async function waitForPositionedTrigger(frame: Frame): Promise<void> {
    await expect(frame.locator('limid-trigger .ai-trigger')).toBeVisible()
    await expect.poll(async () => Number.isFinite((await triggerGeometry(frame)).x)).toBe(true)
}

export function expectTriggerBounds(geometry: Awaited<ReturnType<typeof triggerGeometry>>, padding = 8): void {
    expect(geometry.border.left).toBeGreaterThanOrEqual(padding)
    expect(geometry.border.top).toBeGreaterThanOrEqual(padding)
    expect(geometry.border.right).toBeLessThanOrEqual(geometry.viewport.width - padding)
    expect(geometry.border.bottom).toBeLessThanOrEqual(geometry.viewport.height - padding)
}
