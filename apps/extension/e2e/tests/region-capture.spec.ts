import type { Frame, Locator, Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { card as quickCard, expect, resizeViewport, selectElementText, test, trigger } from '../fixtures/extension'
import { nativeSidePanel } from '../fixtures/native-side-panel'
import { drag, drawAround, host, leaveWithEscape, overlayFrame, painted, preparePage, startCommand, type E2EHooks } from '../fixtures/region-capture'

/**
 * Area recognition on a frozen page. The capture, the drag, recognition and translation are all real.
 */
test.use({ nativeSidePanel: true })

const sample = resolve(import.meta.dirname, '../fixtures/ocr.png')
const RECOGNITION = { timeout: 30_000 }

/** A press and release on the dimmed page, well away from the box and its card. */
async function clickBlank(page: Page, frame: Frame): Promise<void> {
    const { width, height } = await frame.evaluate(() => ({ width: innerWidth, height: innerHeight }))
    await page.mouse.click(width - 12, height - 12)
}
const selectOnPage = 'document.querySelector(\'button[aria-label="Select on page"]\')'
const requestText = (body: unknown): string => JSON.stringify(body)
const IMAGE_LEAK = /image_url|base64|iVBOR|data:image/

for (const variant of [
    { language: 'en', theme: 'light', viewport: undefined },
    { language: 'zh-CN', theme: 'dark', viewport: { width: 560, height: 640 } },
] as const) test(`a command freezes a disabled site, recognizes the drawn area and translates it once: ${variant.language}`, async ({ configureProvider, extensionId, serviceWorker, openFixturePage, server }, info) => {
    const en = variant.language === 'en'
    await configureProvider({ apiKey: 'sk-session', language: variant.language, theme: variant.theme, excludedSites: ['127.0.0.1'] })
    const page = await openFixturePage()
    if (variant.viewport) await resizeViewport(page, variant.viewport)
    const words = await preparePage(page)

    if (en) {
        // Esc leaves before any box exists, and the page gets its focus back.
        await startCommand(serviceWorker, page)
        await overlayFrame(page, extensionId)
        await leaveWithEscape(page)
        await expect(page.locator('#before')).toBeFocused()
    }
    await startCommand(serviceWorker, page)
    const frame = await overlayFrame(page, extensionId)
    await expect(host(page)).toHaveCount(1)
    await expect(frame.locator('.region-hint')).toHaveText(en ? 'Drag to select an area. Press Esc to exit.' : '拖动框选要识别的区域，Esc 退出')
    // The page never receives the screenshot; it only hosts our frame.
    expect(await page.evaluate(() => document.documentElement.outerHTML.includes('data:image'))).toBe(false)
    await page.screenshot({ path: info.outputPath(`overlay-${variant.language}-${variant.theme}.png`) })

    await drawAround(page, frame, words)
    const card = frame.getByRole('region', { name: en ? 'Recognition result' : '识别结果' })
    const source = card.getByRole('group', { name: en ? 'Recognized text' : '识别出的原文' })
    // Mixed recognition alone loses this space; the English pass brings it back.
    await expect(source).toHaveText(/HELLO WORLD/i, RECOGNITION)
    const result = card.locator('.ai-card__result')
    await expect(result).toContainText('Result for:')
    await expect.poll(() => server.requests.filter(request => request.completed).length).toBe(1)
    expect(server.requests).toHaveLength(1)
    expect(requestText(server.requests[0]!.body)).toMatch(/HELLO\s*WORLD/i)
    expect(requestText(server.requests[0]!.body)).not.toMatch(IMAGE_LEAK)
    await page.screenshot({ path: info.outputPath(`card-${variant.language}-${variant.theme}.png`) })

    if (en) {
        // An edited source translates only on request.
        await card.getByRole('button', { name: 'Edit original', exact: true }).click()
        const editor = card.getByRole('textbox', { name: 'Recognized text' })
        await expect(editor).toBeFocused()
        await editor.fill('Dropped edit')
        await page.keyboard.press('Escape')
        await expect(source).toHaveText(/HELLO WORLD/i)
        await expect(card.getByRole('button', { name: 'Edit original', exact: true })).toBeFocused()
        await card.getByRole('button', { name: 'Edit original', exact: true }).click()
        await editor.fill('Reviewed text')
        await page.screenshot({ path: info.outputPath('card-editing.png') })
        expect(server.requests).toHaveLength(1)
        await page.keyboard.press('Control+Enter')
        await expect(source).toHaveText('Reviewed text')
        await expect(result).toContainText('Reviewed text')
        expect(server.requests).toHaveLength(2)

        // Moving the whole box recognizes the new area and translates it again. The same text and defaults may be
        // answered from the Worker's result cache, so the card's result proves the round, not the request count.
        const move = frame.getByRole('button', { name: 'Move the selected area' })
        const bounds = (await move.boundingBox())!
        await drag(page, { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 }, { x: bounds.x + bounds.width / 2 + 8, y: bounds.y + bounds.height / 2 + 6 })
        await expect(source).toHaveText(/HELLO WORLD/i, RECOGNITION)
        await expect(result).toContainText(/HELLO WORLD/i)
        await expect(result).not.toContainText('Reviewed text')
        for (const request of server.requests) expect(requestText(request.body)).not.toMatch(IMAGE_LEAK)
        // A click beside the box leaves, like Esc.
        await clickBlank(page, frame)
        await expect(host(page)).toHaveCount(0)
    } else await leaveWithEscape(page)
    await expect(page.locator('#before')).toBeFocused()
    await expect.poll(() => page.frames().some(candidate => candidate.url().includes('/region-capture.html'))).toBe(false)
})

test('the card translates its text into a picked language and starts the next area with the default again', async ({ configureProvider, extensionId, serviceWorker, openFixturePage, server }) => {
    await configureProvider({ apiKey: 'sk-session', language: 'en' })
    const page = await openFixturePage()
    const words = await preparePage(page)
    await startCommand(serviceWorker, page)
    const frame = await overlayFrame(page, extensionId)
    await drawAround(page, frame, words)
    const target = frame.locator('.ai-card__target'), direction = frame.locator('.region-card .result-language')
    await expect(frame.locator('.ai-card__result')).not.toBeEmpty(RECOGNITION)
    await expect(target).toHaveText('Simplified Chinese')
    await target.click()
    // Escape belongs to the open list; the overlay stays.
    await page.keyboard.press('Escape')
    await expect(frame.locator('.ai-card__menu')).toHaveCount(0)
    await expect(host(page)).toHaveCount(1)
    await target.click()
    await frame.locator('.ai-card__menu [data-value=ja]').click()
    await expect(direction).toHaveAttribute('data-target-language', 'ja')
    await expect.poll(() => server.requests.length).toBe(2)
    expect(requestText(server.requests[1]!.body)).toContain('Japanese')
    await expect(frame.getByRole('button', { name: 'Translate again', exact: true })).toBeEnabled()
    await frame.locator('.region-move').press('ArrowRight')
    // The same words again: the default direction returns, and its first answer comes from the cache.
    await expect(direction).toHaveAttribute('data-target-language', 'zh-Hans', RECOGNITION)
    await expect(frame.locator('.ai-card__result')).not.toBeEmpty()
    expect(server.requests).toHaveLength(2)
})

test('another box is read on the same frozen page, and a blank click closes it', async ({ configureProvider, extensionId, serviceWorker, openFixturePage }) => {
    await configureProvider({ apiKey: 'sk-session', language: 'zh-CN', ocr: { language: 'en' } })
    const page = await openFixturePage()
    const words = await preparePage(page)
    await startCommand(serviceWorker, page)
    const frame = await overlayFrame(page, extensionId)
    const text = frame.getByRole('region', { name: '识别结果' }).getByRole('group', { name: '识别出的原文' })
    await drawAround(page, frame, { ...words, width: words.width / 2 })
    await expect(text).toHaveText(/HELLO/i, RECOGNITION)
    await expect(text).not.toHaveText(/WORLD/i)
    // Starts outside the first box: inside it a drag moves the box, on a handle it resizes it.
    await drawAround(page, frame, { x: words.x - 30, y: words.y - 30, width: words.width + 30, height: words.height + 30 })
    await expect(text).toHaveText(/HELLO WORLD/i, RECOGNITION)
    await expect(host(page)).toHaveCount(1)
    await clickBlank(page, frame)
    await expect(host(page)).toHaveCount(0)
})

test('the side panel button hands the recognized text to the workbench without translating', async ({ configureProvider, context, extensionId, serviceWorker, openFixturePage, server }, info) => {
    await configureProvider({ apiKey: 'sk-session', language: 'en' })
    const page = await openFixturePage()
    const native = await nativeSidePanel(context, extensionId)
    const windowId = await serviceWorker.evaluate(async () => (await chrome.windows.getCurrent()).id!)
    try {
        await native.trigger(page)
        await expect.poll(async () => (await native.contexts()).length).toBe(1)
        const words = await preparePage(page)
        const panel = await native.panel(windowId)
        await expect.poll(() => panel.evaluate<boolean>(`!!${selectOnPage} && !${selectOnPage}.disabled`)).toBe(true)
        await panel.screenshot(info.outputPath('panel-select-button.png'))
        await panel.evaluate(`${selectOnPage}.click()`)

        const frame = await overlayFrame(page, extensionId)
        // The text goes to the panel, so the page only shows the progress.
        await frame.evaluate(() => {
            const seen: string[] = []
            Object.assign(globalThis, { seen })
            new MutationObserver(() => {
                for (const node of document.querySelectorAll('.region-card, .region-status')) seen.push(node.className + ':' + (node.textContent ?? ''))
            }).observe(document.body, { subtree: true, childList: true })
        })
        const seen = frame.waitForFunction(() => (globalThis as unknown as { seen: string[] }).seen.length > 0).then(() => frame.evaluate(() => (globalThis as unknown as { seen: string[] }).seen))
        await drawAround(page, frame, words)
        expect(new Set(await seen)).toEqual(new Set(['region-status:Recognizing…']))
        await expect.poll(() => panel.evaluate<string>('document.querySelector("#workbench-input").value'), RECOGNITION).toMatch(/HELLO\s*WORLD/i)
        await expect(host(page)).toHaveCount(0)
        expect(frame.isDetached()).toBe(true)
        expect(server.requests).toHaveLength(0)
    } finally { await native.dispose() }
})

test('Esc in the side panel leaves the overlay and keeps the text there', async ({ configureProvider, context, extensionId, serviceWorker, openFixturePage }) => {
    await configureProvider({ apiKey: 'sk-session', language: 'en' })
    const page = await openFixturePage()
    const native = await nativeSidePanel(context, extensionId)
    const windowId = await serviceWorker.evaluate(async () => (await chrome.windows.getCurrent()).id!)
    try {
        await native.trigger(page)
        await expect.poll(async () => (await native.contexts()).length).toBe(1)
        await preparePage(page)
        const panel = await native.panel(windowId)
        const text = () => panel.evaluate<string>('document.querySelector("#workbench-input").value')
        await panel.insertText('Kept draft')
        await expect.poll(() => panel.evaluate<boolean>(`!!${selectOnPage} && !${selectOnPage}.disabled`)).toBe(true)
        for (const start of [() => panel.evaluate(`${selectOnPage}.click()`), () => startCommand(serviceWorker, page)]) {
            await start()
            await overlayFrame(page, extensionId)
            // The browser leaves the keyboard with the panel: its input still has the focus.
            await panel.key('Escape')
            await expect(host(page)).toHaveCount(0)
            expect(await text()).toBe('Kept draft')
        }
        // Without an overlay the key is the panel's own again.
        await panel.key('Escape')
        await expect.poll(text).toBe('')
    } finally { await native.dispose() }
})

test('Open in side panel carries the card result into the workbench', async ({ configureProvider, context, extensionId, serviceWorker, openFixturePage, server }) => {
    await configureProvider({ apiKey: 'sk-session', language: 'en' })
    const page = await openFixturePage()
    const words = await preparePage(page)
    const native = await nativeSidePanel(context, extensionId)
    const windowId = await serviceWorker.evaluate(async () => (await chrome.windows.getCurrent()).id!)
    try {
        await startCommand(serviceWorker, page)
        const frame = await overlayFrame(page, extensionId)
        await drawAround(page, frame, words)
        const card = frame.getByRole('region', { name: 'Recognition result' })
        const source = card.getByRole('group', { name: 'Recognized text' })
        await expect(source).toHaveText(/HELLO WORLD/i, RECOGNITION)
        await expect(card.getByRole('button', { name: 'Translate again', exact: true })).toBeVisible()
        const text = await source.innerText()
        const result = await card.locator('.ai-card__result').innerText()

        await card.getByRole('button', { name: 'Open in side panel', exact: true }).click()
        await expect(host(page)).toHaveCount(0)
        await expect.poll(async () => (await native.contexts()).length).toBe(1)
        const panel = await native.panel(windowId)
        await expect.poll(() => panel.evaluate<string>('document.querySelector("#workbench-input").value')).toBe(text)
        await expect.poll(() => panel.evaluate<string>('document.body.innerText')).toContain(result.trim())
        expect(server.requests).toHaveLength(1)
    } finally { await native.dispose() }
})

test('the image menu entry recognizes the right-clicked image at once', async ({ configureProvider, extensionId, serviceWorker, openFixturePage, server }) => {
    await configureProvider({ apiKey: 'sk-session', language: 'en' })
    const page = await openFixturePage()
    const srcUrl = `data:image/png;base64,${readFileSync(sample).toString('base64')}`
    await page.bringToFront()
    await page.evaluate((src) => {
        document.body.style.cssText = 'margin:0;background:white'
        const image = document.createElement('img')
        image.src = src
        image.style.cssText = 'position:absolute;left:40px;top:60px'
        document.body.replaceChildren(image)
        return image.decode()
    }, srcUrl)
    await painted(page)
    await serviceWorker.evaluate(async ({ url, srcUrl }) => {
        const tab = (await chrome.tabs.query({})).find(candidate => candidate.url === url)
        await (globalThis as unknown as { __limidE2E: E2EHooks }).__limidE2E.contextMenuClick({ menuItemId: 'limid.capture-image', srcUrl, frameId: 0, pageUrl: url }, tab)
    }, { url: page.url(), srcUrl })

    const frame = await overlayFrame(page, extensionId)
    await expect(frame.locator('.region-hint')).toHaveCount(0)
    const card = frame.getByRole('region', { name: 'Recognition result' })
    await expect(card.getByRole('group', { name: 'Recognized text' })).toHaveText(/Hello World 123/, RECOGNITION)
    await expect.poll(() => server.requests.filter(request => request.completed).length).toBe(1)
    expect(requestText(server.requests[0]!.body)).not.toMatch(IMAGE_LEAK)
    await card.getByRole('button', { name: 'Close', exact: true }).click()
    await expect(host(page)).toHaveCount(0)
})

test('a missing provider looks the same on the recognition and selection cards', async ({ clearSettings, extensionId, serviceWorker, openFixturePage, server }) => {
    await clearSettings()
    const page = await openFixturePage()
    await selectElementText(page, '#para')
    await trigger(page).click()
    const describe = async (card: Locator) => {
        const error = card.locator('.ai-card__error')
        await expect(error).toContainText('Setup required')
        await expect(error.getByRole('button')).toHaveCount(0)
        return card.evaluate((node) => {
            const box = (selector: string) => node.querySelector(selector)!.getBoundingClientRect()
            const outer = node.getBoundingClientRect(), error = node.querySelector('.ai-card__error')!, style = getComputedStyle(error)
            return {
                text: error.textContent, background: style.backgroundColor, border: style.border, radius: style.borderRadius, padding: style.padding,
                buttons: [...node.querySelectorAll('.ai-card__recovery button')].map(button => button.textContent),
                insets: { left: Math.round(box('.ai-card__error').left - outer.left), right: Math.round(outer.right - box('.ai-card__error').right), actions: Math.round(outer.right - box('.ai-card__recovery').right) },
            }
        })
    }
    const quick = await describe(quickCard(page))
    expect(quick.buttons).toEqual(['Retry', 'Open settings'])
    expect(quick.insets.actions).toBe(quick.insets.right)
    await quickCard(page).getByRole('button', { name: 'Close', exact: true }).click()

    const words = await preparePage(page)
    await startCommand(serviceWorker, page)
    const frame = await overlayFrame(page, extensionId)
    await drawAround(page, frame, words)
    const region = frame.getByRole('region', { name: 'Recognition result' })
    await expect(region.locator('.ai-card__error')).toBeVisible(RECOGNITION)
    expect(await describe(region)).toEqual(quick)
    expect(server.requests).toHaveLength(0)
})
