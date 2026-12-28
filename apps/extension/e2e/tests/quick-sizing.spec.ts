import { expectSelectionBar } from '../fixtures/selection-bar'
import { expectOriginalSpeaker } from '../fixtures/quick-original'
import type { Locator, Page } from '@playwright/test'
import type { Settings } from '@limid/contracts'
import { withKernelWorld } from '../fixtures/frame-context'
import { card, chooseQuickAction, expect, resizeViewport, selectControlText, test, trigger, waitForQuickSizing } from '../fixtures/extension'
import { timerClock, workerTimerClock } from '../fixtures/timer-clock'

const entry = (page: Page) => card(page).getByRole('button', { name: 'Resize card', exact: true })
const host = (page: Page) => page.locator('limid-quick-ui')
const dimensions = (page: Page) => host(page).evaluate(node => {
    const box = node.getBoundingClientRect()
    return { width: box.width, height: box.height, x: box.x, y: box.y }
})
async function open(page: Page): Promise<void> {
    await page.locator('#para').click({ clickCount: 3 })
    await expect(trigger(page)).toBeVisible(); await trigger(page).click()
    await expect(card(page)).toBeVisible(); await expect(entry(page)).toBeEnabled()
}
async function size(page: Page, width: number, height?: number): Promise<void> {
    await expect.poll(async () => Math.abs((await dimensions(page)).width - width)).toBeLessThan(0.05)
    if (height !== undefined) await expect.poll(async () => Math.abs((await dimensions(page)).height - height)).toBeLessThan(0.05)
    // Natural streaming height can change between CDP calls; compare one layout snapshot.
    const bounds = await host(page).evaluate(node => {
        const body = node.shadowRoot?.querySelector('.ai-card'), corner = body?.querySelector('.ai-card__size')
        if (!body || !corner) throw new Error('No actual card or sizing entry geometry')
        const outer = node.getBoundingClientRect(), shell = body.getBoundingClientRect(), button = corner.getBoundingClientRect()
        return { outerHeight: outer.height, shellHeight: shell.height, shellRight: shell.right, shellBottom: shell.bottom, buttonRight: button.right, buttonBottom: button.bottom }
    })
    expect(Math.abs(bounds.shellHeight - bounds.outerHeight)).toBeLessThan(0.05)
    expect(bounds.buttonBottom).toBeLessThanOrEqual(bounds.shellBottom + .02)
    expect(bounds.buttonRight).toBeLessThanOrEqual(bounds.shellRight + .02)
}
async function reachable(target: Locator): Promise<void> {
    await target.focus(); await target.evaluate(node => node.scrollIntoView({ block: 'nearest', inline: 'nearest' }))
    await expect(target).toBeFocused(); await expect(target).toBeInViewport({ ratio: 1 })
    const clipped = await target.evaluate(node => {
        const box = node.getBoundingClientRect(), clips: string[] = []
        for (let parent = node.parentElement; parent; parent = parent.parentElement) {
            const style = getComputedStyle(parent), rect = parent.getBoundingClientRect()
            if (/(auto|scroll|hidden|clip)/.test(style.overflowY) && (box.top < rect.top + parent.clientTop - 1 || box.bottom > rect.top + parent.clientTop + parent.clientHeight + 1)) clips.push(parent.className)
            if (/(auto|scroll|hidden|clip)/.test(style.overflowX) && (box.left < rect.left + parent.clientLeft - 1 || box.right > rect.left + parent.clientLeft + parent.clientWidth + 1)) clips.push(parent.className)
        }
        return clips
    })
    expect(clipped).toEqual([])
}

/** Compare the same layout with and without the hit target, before any focus or scrolling. */
async function expectCorner(page: Page): Promise<void> {
    const grip = entry(page)
    const geometry = await grip.evaluate(button => {
        const root = button.closest('.ai-card')!, tree = button.getRootNode() as ShadowRoot
        const box = button.getBoundingClientRect(), shell = root.getBoundingClientRect()
        const stroke = getComputedStyle(button, '::before')
        const snapshot = () => [root, ...root.querySelectorAll('.ai-card__tools, .ai-card__primary-actions button')].map(el => {
            const { x, y, width, height } = el.getBoundingClientRect()
            return { x, y, width, height }
        })
        const before = snapshot()
        button.setAttribute('hidden', '')
        const without = snapshot()
        button.removeAttribute('hidden')
        const hit = (offset: number) => button.contains(tree.elementFromPoint(box.right - offset, box.bottom - offset))
        return {
            before, without, size: Math.min(box.width, box.height), hits: [hit(6), hit(9), hit(12)],
            right: shell.right - box.right + parseFloat(stroke.right), bottom: shell.bottom - box.bottom + parseFloat(stroke.bottom),
            stroke: [stroke.width, stroke.height], ink: stroke.backgroundImage,
        }
    })
    expect(geometry.before).toEqual(geometry.without)
    expect(geometry.size).toBe(14)
    expect(geometry.hits).toEqual([true, true, true])
    for (const distance of [geometry.right, geometry.bottom]) {
        expect(distance).toBeGreaterThanOrEqual(3)
        expect(distance).toBeLessThanOrEqual(5)
    }
    expect(geometry.stroke).toEqual(['11px', '11px'])
    expect(geometry.ink).toContain('linear-gradient(135deg')
    await grip.hover()
    await expect(grip).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
}

/** Inspect the browser's live-region semantics, including the implicit status role of output. */
async function expectSilentReadout(page: Page): Promise<void> {
    interface Node { nodeName: string; backendNodeId: number; attributes?: string[]; children?: Node[]; shadowRoots?: Node[] }
    const inspector = await page.context().newCDPSession(page)
    try {
        const { root } = await inspector.send('DOM.getDocument', { depth: -1, pierce: true }) as { root: Node }
        const find = (node: Node): Node | undefined => {
            if (node.attributes?.some((value, index, attributes) => index % 2 === 0 && value === 'id' && attributes[index + 1] === 'ai-card-size-panel')) return node.children?.find(child => child.nodeName === 'OUTPUT')
            for (const child of [...node.children ?? [], ...node.shadowRoots ?? []]) { const output = find(child); if (output) return output }
            return undefined
        }
        const output = find(root)
        if (!output) throw new Error('No actual sizing output in the Chromium DOM tree')
        const { nodes } = await inspector.send('Accessibility.getPartialAXTree', { backendNodeId: output.backendNodeId, fetchRelatives: false }) as { nodes: { role?: { value: string }; properties?: { name: string; value: { value: unknown } }[] }[] }
        expect(nodes[0]?.role?.value).toBe('status')
        expect(nodes[0]?.properties?.find(property => property.name === 'live')).toBeUndefined()
    } finally { await inspector.detach() }
}

test('width buttons and entry keys leave height automatic, reset locally, and do not persist or translate', async ({ configureProvider, openFixturePage, serviceWorker, server, extensionId }) => {
    await configureProvider({ apiKey: 'sk-ok', language: 'en', quickCard: { placement: 'remembered' } })
    const page = await openFixturePage('card'), clock = await timerClock(page, extensionId, { delays: [500] })
    await open(page); await expect(card(page)).toHaveAttribute('data-status', 'completed')
    const initial = await dimensions(page), stored = await serviceWorker.evaluate(() => chrome.storage.local.get(null))
    await entry(page).click(); const panel = card(page).getByRole('group', { name: 'Resize card', exact: true })
    await expect(panel).toBeVisible(); await panel.getByRole('button', { name: 'Increase width', exact: true }).click()
    await size(page, 376); await expect(host(page)).not.toHaveAttribute('data-sized')
    await panel.getByRole('button', { name: 'Decrease width', exact: true }).click(); await size(page, 360)
    await panel.getByRole('button', { name: 'Increase height', exact: true }).click(); await size(page, 360, initial.height + 16)
    await panel.getByRole('button', { name: 'Decrease height', exact: true }).click(); await size(page, 360, initial.height)
    await page.keyboard.press('Escape'); await expect(panel).toBeHidden(); await expect(entry(page)).toBeFocused()
    await entry(page).press('Shift+ArrowRight'); await size(page, 424)
    await entry(page).press('Shift+ArrowDown'); await size(page, 424, initial.height + 64)
    await entry(page).press('Home'); await size(page, 360); await expect(host(page)).not.toHaveAttribute('data-sized')
    expect(await serviceWorker.evaluate(() => chrome.storage.local.get(null))).toEqual(stored)
    await clock.runFor(501); expect(server.requests).toHaveLength(1)
    expect(await serviceWorker.evaluate(() => chrome.storage.local.get(null))).toEqual(stored)
    const result = await card(page).locator('.ai-card__result').textContent()
    await card(page).getByRole('button', { name: 'Copy', exact: true }).click(); await expect(card(page).getByRole('button', { name: 'Copied', exact: true })).toBeVisible()
    expect(await card(page).locator('.ai-card__result').textContent()).toBe(result)
    await clock.dispose()
})

test('actual corner dragging, moving and Escape have independent pointer ownership', async ({ configureProvider, openFixturePage, server }) => {
    await configureProvider({ apiKey: 'sk-ok', language: 'en', quickCard: { startPinned: true } })
    const page = await openFixturePage('card'); await open(page); await expect(card(page)).toHaveAttribute('data-status', 'completed')
    await entry(page).click(); await expect(card(page).locator('.ai-size-panel')).toBeVisible(); await expectSilentReadout(page)
    const announcement = await card(page).locator('.ai-size-feedback').textContent()
    const initial = await dimensions(page), button = (await entry(page).boundingBox())!
    const press = { x: button.x + button.width / 2, y: button.y + button.height / 2 }
    await page.mouse.move(press.x, press.y); await page.mouse.down(); await expect(host(page)).toHaveAttribute('data-sizing', '')
    await page.mouse.move(press.x + 800, press.y + 500, { steps: 6 })
    await page.mouse.move(press.x + 80.25, press.y + 48.5, { steps: 6 })
    await expect(card(page).locator('.ai-size-feedback')).toHaveText(announcement ?? '')
    await expect(card(page).locator('.ai-size-panel output')).toContainText(`Width ${Math.round(initial.width + 80.25)}`)
    await page.mouse.up(); await expect(card(page).locator('.ai-size-feedback')).not.toHaveText(announcement ?? '')
    await page.keyboard.press('Escape')
    await size(page, initial.width + 80.25, initial.height + 48.5)
    await expect(host(page)).not.toHaveAttribute('data-sizing'); await expect(card(page).locator('.ai-size-panel')).toBeHidden()
    const held = await dimensions(page), mover = (await card(page).locator('.ai-card__handle').boundingBox())!
    // The free space at the left edge: the target button covers the middle and only drags once the pointer moves.
    await page.mouse.move(mover.x + 2, mover.y + 12); await page.mouse.down()
    await expect(host(page)).toHaveAttribute('data-dragging', ''); await expect(host(page)).not.toHaveAttribute('data-sizing')
    await page.mouse.move(mover.x + 62, mover.y + 42, { steps: 6 }); await page.mouse.up()
    await size(page, held.width, held.height); expect((await dimensions(page)).x).toBeGreaterThan(held.x)
    const next = (await entry(page).boundingBox())!
    await page.mouse.move(next.x + next.width / 2, next.y + next.height / 2); await page.mouse.down()
    await page.mouse.move(next.x + next.width / 2 + 20, next.y + next.height / 2 + 20)
    await page.keyboard.press('Escape'); const cancelled = await dimensions(page)
    await expect(host(page)).not.toHaveAttribute('data-sizing'); await expect(card(page)).toBeVisible()
    await page.mouse.move(next.x + 150, next.y + 100); await page.mouse.up(); await size(page, cancelled.width, cancelled.height)
    await entry(page).click(); await expect(card(page).locator('.ai-size-panel')).toBeVisible()
    await card(page).getByRole('button', { name: 'Unpin card', exact: true }).click()
    await expect(card(page).locator('.ai-size-panel')).toBeHidden(); expect(server.requests).toHaveLength(1)
})

test('compact and expanded dimensions survive source replacement and history navigation independently', async ({ configureProvider, openFixturePage, server }) => {
    await configureProvider({ apiKey: 'sk-ok', language: 'en', quickCard: { layout: 'compact', startPinned: true } })
    const page = await openFixturePage('card'); await open(page); await expect(card(page)).toHaveAttribute('data-status', 'completed')
    await entry(page).press('Shift+ArrowRight'); await entry(page).press('Shift+ArrowDown'); const compact = await dimensions(page)
    await card(page).getByRole('button', { name: 'Show the full card', exact: true }).click(); await size(page, 360)
    await entry(page).press('Shift+ArrowRight'); await entry(page).press('ArrowDown'); const standard = await dimensions(page)
    await card(page).getByRole('button', { name: 'Return to compact card', exact: true }).click(); await size(page, compact.width, compact.height)
    await entry(page).press('Home'); await size(page, 300); await expect(host(page)).not.toHaveAttribute('data-sized')
    await card(page).getByRole('button', { name: 'Show the full card', exact: true }).click(); await size(page, standard.width, standard.height)
    await chooseQuickAction(card(page), 'polish'); await expect(card(page)).toHaveAttribute('data-status', 'completed'); await size(page, standard.width, standard.height)
    await card(page).getByRole('button', { name: 'Back', exact: true }).click(); await size(page, standard.width, standard.height)
    await card(page).getByRole('button', { name: 'Forward', exact: true }).click(); await size(page, standard.width, standard.height)
    const before = server.requests.length
    const mover = (await card(page).locator('.ai-card__handle').boundingBox())!
    await page.mouse.move(mover.x + mover.width / 2, mover.y + 12); await page.mouse.down()
    await page.mouse.move(1150, 100, { steps: 8 }); await page.mouse.up()
    await page.locator('#second').click({ clickCount: 3, position: { x: 12, y: 12 } })
    await expect.poll(() => page.evaluate(() => document.getSelection()?.toString().trim())).toBe('A second sentence for the pinned card.')
    await trigger(page).click(); await expect.poll(() => server.requests.length).toBe(before + 1)
    await expect(card(page)).toHaveAttribute('data-status', 'completed')
    await size(page, 300); expect(server.requests).toHaveLength(before + 1)
    await card(page).getByRole('button', { name: 'Show the full card', exact: true }).click(); await size(page, standard.width, standard.height)
})

for (const layout of ['compact', 'standard'] as const) test(`${layout} corner stays out of the footer through drag and step to 300 × 156`, async ({ configureProvider, openFixturePage, server }) => {
    await configureProvider({ apiKey: 'sk-ok', language: 'en', quickCard: { layout, startPinned: true } })
    const page = await openFixturePage('card')
    await open(page); await expect(card(page)).toHaveAttribute('data-status', 'completed')
    await waitForQuickSizing(page)
    await expectCorner(page)
    const grip = entry(page), corner = (await grip.boundingBox())!
    const start = { x: corner.x + corner.width / 2, y: corner.y + corner.height / 2 }
    await page.mouse.move(start.x, start.y); await page.mouse.down()
    await page.mouse.move(start.x + 80, start.y + 80, { steps: 5 })
    await page.mouse.move(start.x - 150, start.y - 120, { steps: 5 }); await page.mouse.up()
    await size(page, 300, 156)
    await grip.click()
    const panel = card(page).locator('.ai-size-panel')
    await expect(panel.locator('output')).toHaveText('Width 300 · Height 156 px')
    await expect(panel.getByRole('button', { name: 'Decrease width' })).toBeDisabled()
    await expect(panel.getByRole('button', { name: 'Decrease height' })).toBeDisabled()
    await page.keyboard.press('Escape')
    await grip.press('ArrowRight'); await grip.press('ArrowDown'); await size(page, 316, 172)
    await grip.press('Shift+ArrowLeft'); await grip.press('Shift+ArrowUp'); await size(page, 300, 156)
    const again = card(page).getByRole('button', { name: 'Translate again', exact: true })
    const box = (await again.boundingBox())!
    expect(box.x + box.width).toBeLessThanOrEqual((await grip.boundingBox())!.x)
    await expectCorner(page)
    await again.click({ position: { x: box.width - 3, y: box.height - 4 } })
    await expect.poll(() => server.requests.length).toBe(2)
    await expect(card(page)).toHaveAttribute('data-status', 'completed')
    await expect(panel).toBeHidden()
})

test('the write icon stays in the result toolbar and leaves the grip and full silent source reachable', async ({ configureProvider, openFixturePage, extensionId }) => {
    await configureProvider({ apiKey: 'sk-ok', language: 'en', fontSize: 'large' })
    const page = await openFixturePage()
    await withKernelWorld(page, page.mainFrame(), extensionId, async (inspector, contextId) => {
        await inspector.send('Runtime.evaluate', { contextId, expression: 'Object.defineProperty(window, "speechSynthesis", { value: undefined })' })
    })
    await selectControlText(page, '#ta', 0, (await page.locator('#ta').inputValue()).length)
    await trigger(page).click(); await expect(card(page)).toHaveAttribute('data-status', 'completed')
    await entry(page).press('Shift+ArrowLeft'); await size(page, 300)
    await expect(card(page).locator('.ai-card__speak-source')).toHaveCount(0)
    const source = card(page).locator('.ai-card__lookup textarea')
    expect(await source.evaluate(field => field.getBoundingClientRect().width - parseFloat(getComputedStyle(field).paddingLeft) - parseFloat(getComputedStyle(field).paddingRight))).toBe(248)
    expect(await card(page).locator('.lookup-candidate-slot').evaluate(node => node.getBoundingClientRect().height)).toBe(0)
    const write = card(page).locator('.ai-card__write')
    const first = await card(page).getByRole('button', { name: 'Copy', exact: true }).boundingBox()
    expect((await write.boundingBox())!.y).toBe(first!.y)
    await expectCorner(page)
    await entry(page).press('Shift+ArrowUp')
    await reachable(entry(page))
    await reachable(write)
    const edge = (await write.boundingBox())!
    expect(edge.x + edge.width).toBeLessThanOrEqual((await entry(page).boundingBox())!.x)
    const result = await card(page).locator('.ai-card__result').innerText()
    await write.click({ position: { x: edge.width - 4, y: edge.height - 4 } })
    await expect(card(page)).toHaveCount(0)
    await expect(page.locator('#ta')).toHaveValue(result)
})

test('short fractional card keeps both long texts, a forced-color action and the grip reachable at 125%', async ({ configureProvider, openFixturePage, server }) => {
    await configureProvider({ apiKey: 'sk-generation', language: 'en', fontSize: 'large', quickCard: { startPinned: true } })
    const page = await openFixturePage('card')
    await page.locator('#para').evaluate(node => { node.textContent = 'The bank handles currency and deposits. '.repeat(24) })
    await open(page); await expect(card(page)).toHaveAttribute('data-status', 'completed')
    const root = card(page), source = root.locator('.ai-card__lookup textarea')
    await expect(source).toBeVisible()
    await entry(page).press('ArrowDown')
    await page.emulateMedia({ forcedColors: 'active' })
    await page.evaluate(() => { document.documentElement.style.width = '319.625px' })
    await resizeViewport(page, { width: 320, height: 240 })
    await size(page, 304, 224)
    const reading = root.locator('.ai-card__reading')
    await expect.poll(() => root.locator('.ai-card__body').evaluate(node => node.scrollHeight - node.clientHeight)).toBe(0)
    for (const box of [source, reading]) {
        await expect(box).toBeInViewport({ ratio: 1 })
        expect(await box.evaluate(node => node.scrollHeight > node.clientHeight)).toBe(true)
    }
    await source.focus(); await page.keyboard.press('Control+Home')
    for (let i = 0; i < 3; i++) await page.keyboard.press('Shift+ArrowRight')
    await expectSelectionBar(root, 'Look up', 'The')
    await page.keyboard.press('Escape')
    await expect(root.locator('.selection-bar:visible')).toHaveCount(0)
    await reachable(entry(page)); await reachable(root.getByRole('button', { name: 'Copy', exact: true }))
    expect(server.requests).toHaveLength(1)
})

for (const format of ['text', 'markdown'] as const) test(`explicit height gives a long ${format} result more visible reading space and survives viewport clamps`, async ({ configureProvider, openFixturePage, server, serviceWorker }) => {
    await configureProvider({ apiKey: 'sk-generation', language: 'en', quickCard: { startPinned: true } })
    await serviceWorker.evaluate(async format => { const settings = (await chrome.storage.local.get('settings')).settings as Settings; settings.actions.find(action => action.id === 'translate')!.outputRenderingFormat = format; settings.revision++; await chrome.storage.local.set({ settings }) }, format)
    const page = await openFixturePage('card'); await resizeViewport(page, { width: 1280, height: 1000 })
    await page.locator('#para').evaluate(node => { node.textContent = 'A detailed passage about reading comfortably and comparing the translated paragraphs. '.repeat(30) })
    await open(page); await expect(card(page)).toHaveAttribute('data-status', 'completed')
    const root = card(page), reading = root.locator('.ai-card__reading'), frame = root.locator('.ai-card__body')
    const source = root.locator('.ai-card__lookup textarea')
    await expect(source).toBeVisible()
    await expectOriginalSpeaker(root, source)
    const speaker = (await root.locator('.ai-card__speak-source').boundingBox())!
    const controlsBox = (await root.locator('.ai-card__controls').boundingBox())!
    const readingBox = (await reading.boundingBox())!
    expect((await source.boundingBox())!.width).toBeCloseTo(controlsBox.width - 2, 1)
    expect(readingBox.y - (controlsBox.y + controlsBox.height)).toBeCloseTo(8, 1)
    expect(await source.evaluate(field => getComputedStyle(field).paddingInline)).toBe('12px')
    const scroll = (node: Locator) => node.evaluate(el => el.scrollTop)
    const beforePage = await page.evaluate(() => scrollY)
    const checkScroll = async (original: number, result: number) => {
        expect(await scroll(source)).toBe(original); expect(await scroll(reading)).toBe(result)
        expect(await frame.evaluate(el => [el.scrollTop, el.scrollHeight - el.clientHeight])).toEqual([0, 0])
        expect(await page.evaluate(() => scrollY)).toBe(beforePage)
        for (const viewport of [source, reading]) expect(await viewport.evaluate(el => el.scrollHeight > el.clientHeight && getComputedStyle(el).overflowY === 'auto')).toBe(true)
    }
    const wheel = async (target: Locator) => {
        const before = await scroll(target)
        await target.hover(); await page.mouse.wheel(0, 96)
        await expect.poll(() => scroll(target)).toBeGreaterThan(before)
        return scroll(target)
    }
    const original = await wheel(source); await checkScroll(original, 0)
    expect(await root.locator('.ai-card__speak-source').boundingBox()).toEqual(speaker)
    const result = await wheel(reading); await checkScroll(original, result)
    const visible = () => card(page).locator('.ai-card__result').evaluate(node => {
        const result = node.getBoundingClientRect(), reading = node.closest('.ai-card__reading')!.getBoundingClientRect(), body = node.closest('.ai-card__body')!.getBoundingClientRect()
        return Math.max(0, Math.min(result.bottom, reading.bottom, body.bottom) - Math.max(result.top, reading.top, body.top))
    })
    const initial = await visible(), grip = (await entry(page).boundingBox())!
    const start = { x: grip.x + grip.width / 2, y: grip.y + grip.height / 2 }
    await page.mouse.move(start.x, start.y); await page.mouse.down()
    await page.mouse.move(start.x, start.y - 96, { steps: 5 })
    await expect(host(page)).toHaveAttribute('data-sized', '')
    await checkScroll(original, result)
    await page.mouse.up(); await checkScroll(original, result)
    const nextResult = await wheel(reading); await checkScroll(original, nextResult)
    const nextOriginal = await wheel(source); await checkScroll(nextOriginal, nextResult)
    await entry(page).press('Home'); await checkScroll(nextOriginal, nextResult)
    await entry(page).press('Shift+ArrowDown'); await entry(page).press('Shift+ArrowDown')
    await checkScroll(nextOriginal, nextResult)
    await root.getByRole('button', { name: 'Copy', exact: true }).click({ trial: true })
    await expect.poll(visible).toBeGreaterThan(initial + 80)
    expect(await card(page).locator('.ai-card__reading').evaluate(node => getComputedStyle(node).maxHeight)).toBe('none')
    await entry(page).press('Shift+ArrowRight'); const preferred = await dimensions(page)
    await resizeViewport(page, { width: 320, height: 240 }); await expect.poll(async () => (await dimensions(page)).width).toBeLessThanOrEqual(304)
    await expect.poll(async () => (await dimensions(page)).height).toBeLessThanOrEqual(224)
    await reachable(card(page).getByRole('button', { name: 'Close', exact: true })); await reachable(entry(page)); await reachable(card(page).getByRole('button', { name: 'Copy', exact: true }))
    await resizeViewport(page, { width: 1280, height: 1000 }); await size(page, preferred.width, preferred.height)
    expect(server.requests).toHaveLength(1)
})

test('dictionary sizing preserves native copy and does not trigger automatic lookup or hover', async ({ configureProvider, openFixturePage, serviceWorker, context, server, extensionId }) => {
    await configureProvider({ apiKey: 'sk-inline', language: 'en' })
    await serviceWorker.evaluate(async () => { const settings = (await chrome.storage.local.get('settings')).settings as Settings; settings.rendering.wordHover = true; settings.rendering.lookupAutomatically = true; settings.revision++; await chrome.storage.local.set({ settings }) })
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    const page = await openFixturePage('card'), clock = await timerClock(page, extensionId, { delays: [500, 5000] })
    await page.locator('#para').evaluate(node => { node.textContent = 'serendipity' }); await open(page); await expect(card(page)).toHaveAttribute('data-status', 'completed')
    await expect(card(page).locator('.ai-card__tag')).toHaveText('Dictionary')
    const copy = card(page).getByRole('button', { name: /^(Copy|Copied)$/ })
    await copy.click(); const original = await page.evaluate(() => navigator.clipboard.readText()); expect(original).toContain('Word: serendipity')
    await entry(page).press('Shift+ArrowRight'); await entry(page).press('Shift+ArrowDown'); await expect(host(page)).toHaveAttribute('data-sized', '')
    await clock.runFor(5001); expect(server.requests).toHaveLength(1); expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(original)
    await copy.click(); expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(original)
    const source = card(page).locator('.ai-card__lookup-source textarea'); await source.focus(); await page.keyboard.press('Control+A'); await page.keyboard.press('Control+c')
    expect(await source.evaluate(node => ({ start: (node as HTMLTextAreaElement).selectionStart, end: (node as HTMLTextAreaElement).selectionEnd }))).toEqual({ start: 0, end: 11 })
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('serendipity'); await clock.runFor(501); expect(server.requests).toHaveLength(1)
    await clock.dispose()
})

for (const language of ['en', 'zh-CN'] as const) test(`fractional 320x240 at 125% text keeps ${language} controls reachable`, async ({ configureProvider, openFixturePage, server, serviceWorker }, info) => {
    await configureProvider({ apiKey: 'sk-ok', language, theme: language === 'en' ? 'dark' : 'light', fontSize: 'large', quickCard: { startPinned: true } })
    const page = await openFixturePage('card'); await resizeViewport(page, { width: 320, height: 240 })
    await page.evaluate(() => { document.documentElement.style.width = '319.625px'; document.body.style.padding = '8px'; document.body.style.height = '900px' })
    await page.locator('#para').click({ clickCount: 3 }); await trigger(page).click()
    const sizing = card(page).getByRole('button', { name: language === 'en' ? 'Resize card' : '调整卡片大小', exact: true })
    await expect(sizing).toBeEnabled(); await expect(card(page)).toHaveAttribute('data-status', 'completed')
    await sizing.press('Shift+ArrowDown'); await sizing.press('ArrowLeft')
    const fractional = (await sizing.boundingBox())!, before = await dimensions(page)
    await page.mouse.move(fractional.x + fractional.width / 2, fractional.y + fractional.height / 2); await page.mouse.down()
    await page.mouse.move(fractional.x + fractional.width / 2 + .375, fractional.y + fractional.height / 2 - .625); await page.mouse.up()
    const after = await dimensions(page); expect(after.width).toBeGreaterThan(before.width)
    await sizing.click(); const panel = card(page).locator('.ai-size-panel'); await expect(panel).toBeVisible()
    for (const button of await panel.getByRole('button').all()) if (await button.isEnabled()) await reachable(button)
    await page.keyboard.press('Escape'); await expect(sizing).toBeFocused()
    await reachable(card(page).getByRole('button', { name: language === 'en' ? 'Close' : '关闭', exact: true })); await reachable(sizing)
    const geometry = await host(page).evaluate(node => { const box = node.getBoundingClientRect(); return { x: box.x, y: box.y, right: box.right, bottom: box.bottom, width: Math.min(innerWidth, document.documentElement.clientWidth), height: innerHeight, overflow: document.documentElement.scrollWidth - innerWidth } })
    expect(geometry.x).toBeGreaterThanOrEqual(8); expect(geometry.y).toBeGreaterThanOrEqual(8)
    expect(geometry.right).toBeLessThanOrEqual(geometry.width - 8 + .02); expect(geometry.bottom).toBeLessThanOrEqual(geometry.height - 8 + .02); expect(geometry.overflow).toBeLessThanOrEqual(0)
    await page.screenshot({ path: info.outputPath('fractional-sized-card.png') }); expect(server.requests).toHaveLength(1)
    if (language === 'en') {
        await serviceWorker.evaluate(async () => { const [tab] = await chrome.tabs.query({ active: true, currentWindow: true }); if (tab?.id === undefined) throw new Error('No active native tab'); await chrome.tabs.setZoom(tab.id, 1.25) })
        await expect.poll(() => page.evaluate(() => innerWidth)).toBeLessThan(320)
        await reachable(sizing); await reachable(card(page).getByRole('button', { name: 'Close', exact: true }))
    }
})

async function expectStopOnRight(page: Page): Promise<void> {
    const stop = card(page).getByRole('button', { name: 'Stop', exact: true })
    await expect(stop).toBeEnabled()
    const box = (await card(page).boundingBox())!, button = (await stop.boundingBox())!
    expect(box.x + box.width - button.x - button.width).toBeLessThan(24)
}

test('Stop stays on the right before the first provider response', async ({ configureProvider, openFixturePage, server }) => {
    await configureProvider({ apiKey: 'sk-generation', language: 'en' })
    const page = await openFixturePage('card'), release = server.holdNextStream('before-response')
    try {
        await open(page)
        await expect.poll(() => server.requests.length).toBe(1)
        await expectStopOnRight(page)
    } finally { release() }
    await expect(card(page)).toHaveAttribute('data-status', 'completed')
})

for (const action of ['Stop', 'Close', 'Open in side panel'] as const) test(`resizing a held stream preserves ${action} cancellation and a new card starts at defaults`, async ({ configureProvider, openFixturePage, serviceWorker, extensionId, server }) => {
    await configureProvider({ apiKey: 'sk-generation', language: 'en', quickCard: { startPinned: true } })
    const page = await openFixturePage('card'), workerClock = await workerTimerClock(serviceWorker, [60_000, 600_000])
    const clock = await timerClock(page, extensionId, { delays: [5000] }), release = server.holdNextStream()
    await page.locator('#para').evaluate(node => { node.textContent = 'The quick brown fox reads a longer passage before the next held delta arrives. '.repeat(20) })
    await open(page); await expect(card(page)).toHaveAttribute('data-status', 'streaming'); await expect(card(page).locator('.ai-card__result')).not.toBeEmpty()
    await entry(page).press('Shift+ArrowRight'); await expect(host(page)).not.toHaveAttribute('data-sized')
    await expectStopOnRight(page)
    const automaticHeight = (await dimensions(page)).height
    const firstLength = (await card(page).locator('.ai-card__result').textContent())!.length
    await release.advance(); await expect.poll(async () => (await card(page).locator('.ai-card__result').textContent())!.length).toBeGreaterThan(firstLength)
    expect((await dimensions(page)).height).toBeGreaterThanOrEqual(automaticHeight)
    await entry(page).press('Shift+ArrowDown'); const explicit = await dimensions(page)
    await release.advance(); await size(page, explicit.width, explicit.height)
    await card(page).getByRole('button', { name: action, exact: true }).click()
    await expect.poll(() => server.requests[0]?.aborted).toBe(true); release()
    if (action === 'Stop') { await expect(card(page)).toHaveAttribute('data-status', 'cancelled'); await size(page, explicit.width, explicit.height); await card(page).getByRole('button', { name: 'Close', exact: true }).click() }
    await expect(card(page)).toHaveCount(0)
    await clock.runFor(5001); await workerClock.runFor(600_001); expect(server.requests).toHaveLength(1)
    await page.bringToFront(); await page.mouse.click(8, 8); await open(page)
    await expect(card(page)).toHaveAttribute('data-status', 'completed'); await size(page, 360); await expect(host(page)).not.toHaveAttribute('data-sized')
    expect(server.requests).toHaveLength(2)
    await clock.dispose(); await workerClock.dispose()
})

for (const autoOpen of [false, true]) test(`page drag released on the pinned card autoOpen=${autoOpen}`, async ({ configureProvider, openFixturePage, server, extensionId }, info) => {
    await configureProvider({ apiKey: 'sk-ok', language: 'en', theme: 'light', autoOpen, quickCard: { startPinned: true } })
    const page = await openFixturePage('card')
    await resizeViewport(page, { width: 1200, height: 760 })
    const clock = await timerClock(page, extensionId, { delays: [300, 500], frames: true })
    await selectControlText(page, '#ta', 0, 9)
    await trigger(page).click()
    await expect(card(page)).toHaveAttribute('data-status', 'completed')
    const box = await dimensions(page), y = box.y + 24, right = box.x + box.width
    const text = 'A second sentence for the pinned card.'
    const start = await page.locator('#second').evaluate((node, { right, y }) => {
        for (const sibling of document.querySelectorAll<HTMLElement>('#second ~ :not(limid-quick-ui)')) sibling.hidden = true
        node.style.cssText = `position:fixed;margin:0;left:${right + 24}px;top:${y - 12}px;width:max-content;line-height:24px`
        document.addEventListener('pointerup', event => {
            if (event.isTrusted && event.target instanceof Element) node.dataset.release = event.target.localName
        }, { capture: true, once: true })
        return node.getBoundingClientRect().left + 1
    }, { right, y })
    await page.mouse.move(start, y)
    await page.mouse.down()
    await page.mouse.move(right - 64, y, { steps: 12 })
    await page.mouse.up()
    await expect(page.locator('#second')).toHaveAttribute('data-release', 'limid-quick-ui')
    expect(await page.evaluate(() => getSelection()?.toString().trim())).toBe(text)
    if (autoOpen) {
        await expect.poll(() => clock.pending()).toContainEqual({ remaining: 300 })
        await clock.runFor(299)
        expect(server.requests).toHaveLength(1)
        await clock.runFor(1)
    } else {
        await expect(trigger(page)).toBeVisible()
        expect(server.requests).toHaveLength(1)
        await page.screenshot({ path: info.outputPath('pinned-release.png') })
        await trigger(page).click()
    }
    await expect(card(page).locator('.ai-card__lookup textarea')).toHaveValue(text)
    await expect(card(page)).toHaveAttribute('data-status', 'completed')
    await expect(trigger(page)).toHaveCount(0)
    expect(server.requests).toHaveLength(2)
    await clock.runFor(500)
    expect(server.requests).toHaveLength(2)
    expect(JSON.stringify(server.requests[1]!.body)).toContain(text)
    await clock.dispose()
})

test('resizing a contextual lookup card keeps identity inside the inset source box and spaced above reading', async ({ configureProvider, openFixturePage, server }) => {
    await configureProvider({ apiKey: 'sk-context', language: 'zh-CN', quickCard: { startPinned: true } })
    const page = await openFixturePage('quick-contextual')
    await resizeViewport(page, { width: 1024, height: 820 })
    await page.locator('#source').click({ clickCount: 3 })
    await expect(trigger(page)).toBeVisible(); await trigger(page).click()
    const root = card(page)
    await expect(root).toHaveAttribute('data-status', 'completed')
    const source = root.locator('.ai-card__lookup textarea')
    await source.focus()
    await source.evaluate(node => { (node as HTMLTextAreaElement).setSelectionRange(4, 8); node.dispatchEvent(new Event('select', { bubbles: true })) })
    await root.locator('.lookup-submit').click()
    const identity = root.locator('.ai-card__lookup-identity')
    await expect(identity).toBeVisible()
    await expect(root).toHaveAttribute('data-status', 'completed')
    const assertSeparated = async () => {
        const boxes = await root.evaluate(node => {
            const c = node.querySelector('.ai-card__controls')!.getBoundingClientRect()
            const id = node.querySelector('.ai-card__lookup-identity')!.getBoundingClientRect()
            const r = node.querySelector('.ai-card__reading')!.getBoundingClientRect()
            const text = node.querySelector('.ai-card__result')!.getBoundingClientRect()
            return { controlsBottom: c.bottom, identityBottom: id.bottom, readingTop: r.top, textTop: text.top }
        })
        expect(boxes.identityBottom).toBeLessThanOrEqual(boxes.controlsBottom + 0.5)
        expect(boxes.readingTop - boxes.controlsBottom).toBeGreaterThanOrEqual(7.5)
        return boxes
    }
    // 8px stays outside the scrolled text; the text itself adds 4px, so the two never stack into a wide blank band.
    const unscrolled = await assertSeparated()
    expect(unscrolled.textTop - unscrolled.controlsBottom).toBeCloseTo(12, 0)
    const grip = root.locator('.ai-card__size'), corner = (await grip.boundingBox())!
    const start = { x: corner.x + corner.width / 2, y: corner.y + corner.height / 2 }
    await page.mouse.move(start.x, start.y); await page.mouse.down()
    await page.mouse.move(start.x + 60, start.y + 120, { steps: 6 }); await page.mouse.up()
    await expect(host(page)).toHaveAttribute('data-sized', '')
    await assertSeparated()
    const corner2 = (await grip.boundingBox())!
    await page.mouse.move(corner2.x + corner2.width / 2, corner2.y + corner2.height / 2); await page.mouse.down()
    await page.mouse.move(corner2.x - 40, corner2.y - 160, { steps: 6 }); await page.mouse.up()
    await assertSeparated()
    expect(server.requests).toHaveLength(2)
})

test('a short result keeps its spacing while the card is enlarged and tightens only when the text no longer fits', async ({ configureProvider, openFixturePage, server }, info) => {
    await configureProvider({ apiKey: 'sk-ok', language: 'en', quickCard: { startPinned: true } })
    const page = await openFixturePage('card')
    await resizeViewport(page, { width: 1024, height: 820 })
    await open(page)
    await expect(card(page)).toHaveAttribute('data-status', 'completed')
    const layout = () => host(page).evaluate(node => {
        const root = node.shadowRoot!, top = node.getBoundingClientRect().top
        const box = (name: string) => { const rect = root.querySelector(name)!.getBoundingClientRect(); return { top: Math.round((rect.top - top) * 10) / 10, height: Math.round(rect.height * 10) / 10 } }
        const body = root.querySelector('.ai-card__body')!
        return { short: node.hasAttribute('data-short'), hidden: body.scrollHeight - body.clientHeight, spacing: { header: box('.ai-card__header').height, source: box('.ai-card__controls'), text: box('.ai-card__result').top } }
    })
    const natural = await layout(), start = await dimensions(page)
    expect(start.height).toBeLessThan(260); expect(natural).toMatchObject({ short: false, hidden: 0 })
    const corner = (await entry(page).boundingBox())!, x = corner.x + corner.width / 2, y = corner.y + corner.height / 2
    await page.mouse.move(x, y); await page.mouse.down()
    // Across the height below which a card may tighten, and back.
    for (const down of [2, 20, 100, 20]) {
        await page.mouse.move(x, y + down); await size(page, start.width, start.height + down)
        expect(await layout()).toEqual(natural)
    }
    await page.screenshot({ path: info.outputPath('enlarged.png') })
    await page.mouse.move(x, y - 300); await size(page, start.width, 156)
    expect(await layout()).toMatchObject({ short: true, hidden: 0 })
    await page.screenshot({ path: info.outputPath('smallest.png') })
    await page.mouse.move(x, y + 20); await size(page, start.width, start.height + 20)
    expect(await layout()).toEqual(natural)
    await page.mouse.up()
    expect(server.requests).toHaveLength(1)
})
