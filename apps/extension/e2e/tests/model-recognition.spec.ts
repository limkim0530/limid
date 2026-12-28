import type { Frame, Page } from '@playwright/test'
import { resolve } from 'node:path'
import { expect, resizeViewport, test } from '../fixtures/extension'
import { sentPicture, type FixtureServer } from '../fixtures/fixture-server'
import { nativeSidePanel } from '../fixtures/native-side-panel'
import { choosePageSelect } from '../fixtures/page-controls'
import { drag, drawAround, host, leaveWithEscape, overlayFrame, preparePage, startCommand } from '../fixtures/region-capture'

/**
 * Recognition by a configured model. The fake provider answers a picture with its size, so a text on the screen names
 * the picture it came from. The capture, the box, the port and the request are real.
 */
test.use({ nativeSidePanel: true })

const MODEL = { providerId: 'e2e', modelId: 'gpt-4o-mini' }
const RECEIVER = 'E2E provider · gpt-4o-mini'
const LOCAL = { timeout: 30_000 }
const sample = resolve(import.meta.dirname, '../fixtures/ocr.png')
const pictures = (server: FixtureServer) => server.requests.filter(request => sentPicture(request.body))
const card = (frame: Frame) => frame.locator('.region-card')
const source = (frame: Frame) => card(frame).locator('div.ai-card__source-text')

/** Size of the box in picture pixels. */
async function boxSize(frame: Frame): Promise<string> {
    return frame.evaluate(() => {
        const canvas = document.querySelector('canvas')!, box = document.querySelector<HTMLElement>('.region-box')!
        return `${Math.round(Number.parseFloat(box.style.width) / 100 * canvas.width)}x${Math.round(Number.parseFloat(box.style.height) / 100 * canvas.height)}`
    })
}
async function moveBox(page: Page, frame: Frame): Promise<void> {
    const box = (await frame.locator('.region-move').boundingBox())!, x = box.x + box.width / 2, y = box.y + box.height / 2
    await drag(page, { x, y }, { x: x + 8, y: y + 6 })
}

test('recognizes on this device when that is the method, without offering the configured model', async ({ configureProvider, extensionId, serviceWorker, openFixturePage, server }, info) => {
    await configureProvider({ apiKey: 'sk-session', language: 'zh-CN', ocr: { model: MODEL } })
    const page = await openFixturePage(), words = await preparePage(page)
    await startCommand(serviceWorker, page)
    const frame = await overlayFrame(page, extensionId)
    await expect(frame.locator('.region-hint')).toHaveText('拖动框选要识别的区域，Esc 退出')
    await drawAround(page, frame, words)
    await expect(source(frame)).toHaveText(/HELLO WORLD/i, LOCAL)
    await expect(card(frame).locator('.ai-card__result')).toContainText('Result for:')
    await expect(card(frame).locator('.ai-card__site-model')).toHaveCount(0)
    await expect(card(frame).getByRole('button', { name: /模型/ })).toHaveCount(0)
    await page.screenshot({ path: info.outputPath('local-result.png') })
    await moveBox(page, frame)
    await expect(source(frame)).toHaveText(/HELLO WORLD/i, LOCAL)
    expect(pictures(server)).toHaveLength(0)
})

for (const variant of [
    { language: 'en', theme: 'light', viewport: undefined, note: `Recognition model: ${RECEIVER}`, adjusted: 'The area was adjusted', again: 'Recognize again' },
    { language: 'zh-CN', theme: 'dark', viewport: { width: 560, height: 640 }, note: `识别模型：${RECEIVER}`, adjusted: '选框已调整', again: '重新识别' },
] as const) test(`the chosen model gets each new box once and an adjusted one only on request: ${variant.language}`, async ({ configureProvider, extensionId, serviceWorker, openFixturePage, server }, info) => {
    await configureProvider({ apiKey: 'sk-session', language: variant.language, theme: variant.theme, ocr: { model: MODEL, useModel: true } })
    const page = await openFixturePage()
    if (variant.viewport) await resizeViewport(page, variant.viewport)
    const words = await preparePage(page)
    await startCommand(serviceWorker, page)
    const frame = await overlayFrame(page, extensionId)
    await expect(frame.locator('.region-hint > span')).toHaveText(variant.note)
    await page.screenshot({ path: info.outputPath('hint.png') })
    await drawAround(page, frame, words)
    await expect(source(frame)).toHaveText(`Picture ${await boxSize(frame)}`)
    const note = card(frame).locator('.ai-card__site-model')
    await expect(note).toHaveText(variant.note)
    expect((await note.boundingBox())!.y).toBeLessThan((await source(frame).boundingBox())!.y)
    // The text goes on to the usual translation, which carries no picture.
    await expect(card(frame).locator('.ai-card__result')).toContainText('Result for:')
    await page.screenshot({ path: info.outputPath('model-result.png') })
    expect(pictures(server)).toHaveLength(1)
    expect(server.requests).toHaveLength(2)

    const status = card(frame).getByRole('status')
    await moveBox(page, frame)
    await expect(status).toHaveText(variant.adjusted)
    const corner = (await frame.locator('[data-handle="bottom-right"]').boundingBox())!
    await drag(page, { x: corner.x + 7, y: corner.y + 7 }, { x: corner.x - 13, y: corner.y + 17 })
    await expect(status).toHaveText(variant.adjusted)
    await frame.locator('.region-move').press('ArrowRight')
    await expect(status).toHaveText(variant.adjusted)
    await page.screenshot({ path: info.outputPath('adjusted.png') })
    // Every adjustment above has been shown; none of them has opened a request.
    expect(pictures(server)).toHaveLength(1)

    const size = await boxSize(frame)
    await card(frame).getByRole('button', { name: variant.again, exact: true }).click()
    await expect(source(frame)).toHaveText(`Picture ${size}`)
    expect(pictures(server)).toHaveLength(2)
})

test('a new box and Esc both abort the picture that is on its way', async ({ configureProvider, extensionId, serviceWorker, openFixturePage, server }, info) => {
    await configureProvider({ apiKey: 'sk-session', language: 'en', ocr: { model: MODEL, useModel: true } })
    const page = await openFixturePage(), words = await preparePage(page)
    await startCommand(serviceWorker, page)
    const frame = await overlayFrame(page, extensionId)
    server.holdNextStream('before-response')
    await drawAround(page, frame, words)
    await expect.poll(() => pictures(server).length).toBe(1)
    await expect(card(frame).getByRole('status')).toHaveText(`Recognizing with ${RECEIVER}…`)
    await page.screenshot({ path: info.outputPath('running.png') })
    // Each new box starts outside the previous one: inside it a drag moves the box, on a handle it resizes it.
    await drawAround(page, frame, { ...words, x: words.x - 30, y: words.y - 30 })
    await expect.poll(() => pictures(server)[0]!.aborted).toBe(true)
    await expect(source(frame)).toHaveText(`Picture ${await boxSize(frame)}`)
    expect(pictures(server)).toHaveLength(2)

    await expect(card(frame).locator('.ai-card__result')).toContainText('Result for:')
    server.holdNextStream('before-response')
    await drawAround(page, frame, { ...words, y: words.y + words.height + 60 })
    await expect.poll(() => pictures(server).length).toBe(3)
    await leaveWithEscape(page)
    await expect.poll(() => pictures(server)[2]!.aborted).toBe(true)
})

test('a refused picture is explained without another method, and nothing is sent to a deleted model', async ({ configureProvider, extensionId, serviceWorker, openFixturePage, server }, info) => {
    await configureProvider({ apiKey: 'sk-no-images', language: 'zh-CN', ocr: { model: MODEL, useModel: true } })
    const page = await openFixturePage(), words = await preparePage(page)
    await startCommand(serviceWorker, page)
    let frame = await overlayFrame(page, extensionId)
    await drawAround(page, frame, words)
    const error = () => card(frame).getByRole('alert')
    await expect(error()).toContainText('提供方拒绝了请求，所选模型可能不支持图片。')
    await expect(card(frame).locator('.ai-card__recovery button')).toHaveText(['重试', '打开设置'])
    await page.screenshot({ path: info.outputPath('refused.png') })
    expect(server.requests).toHaveLength(1)
    await leaveWithEscape(page)

    await configureProvider({ apiKey: 'sk-session', language: 'zh-CN', ocr: { model: { ...MODEL, modelId: 'deleted-model' }, useModel: true } })
    await startCommand(serviceWorker, page)
    frame = await overlayFrame(page, extensionId)
    await expect(frame.locator('.region-hint')).toHaveText('拖动框选要识别的区域，Esc 退出')
    await drawAround(page, frame, words)
    await expect(error()).toContainText('识别模型已不存在，请在设置中重新选择。')
    expect(pictures(server)).toHaveLength(1)
})

test('the side panel names the model and sends its image only with Recognize text', async ({ context, configureProvider, extensionId, server }, info) => {
    await configureProvider({ apiKey: 'sk-session', protocol: 'gemini-generate-content', model: 'gemini-3.5-flash-lite', language: 'en', ocr: { model: { providerId: 'e2e', modelId: 'gemini-3.5-flash-lite' } } })
    const page = await context.newPage()
    await page.setViewportSize({ width: 380, height: 820 })
    await page.goto(`chrome-extension://${extensionId}/sidepanel.html`)
    await page.getByRole('button', { name: 'Recognize text in image' }).click()
    const dialog = page.locator('dialog'), run = dialog.getByRole('button', { name: 'Recognize text', exact: true })
    await expect(dialog.locator('.ocr-local')).toHaveText('Images stay on this device')
    await dialog.locator('input[type=file]').setInputFiles(sample)
    const method = dialog.getByRole('combobox', { name: 'Recognition method' })
    for (const width of [640, 380]) {
        await page.setViewportSize({ width, height: 820 })
        await method.click()
        const menu = dialog.getByRole('listbox')
        await expect(menu).toBeVisible()
        const fit = await dialog.evaluate(el => {
            const box = el.getBoundingClientRect(), list = el.querySelector('[role="listbox"]')?.getBoundingClientRect()
            return { overflow: el.scrollWidth > el.clientWidth, inside: !!list && list.left >= box.left - 0.5 && list.right <= box.right + 0.5 }
        })
        expect(fit, `width ${width}`).toEqual({ overflow: false, inside: true })
        await page.keyboard.press('Escape')
        await expect(menu).toBeHidden()
    }
    const receiver = 'Recognition model: E2E provider · gemini-3.5-flash-lite'
    await choosePageSelect(method, 'model')
    await expect(dialog.locator('.ocr-local')).toHaveText(receiver)
    await expect(dialog.getByRole('combobox', { name: 'Recognition language' })).toHaveCount(0)
    await page.screenshot({ path: info.outputPath('panel-model.png') })
    expect(server.requests).toHaveLength(0)
    const size = /(\d+) × (\d+) px/.exec(await dialog.locator('.ocr-preview-caption').innerText())!
    server.holdNextStream('before-response')
    await run.click()
    await expect.poll(() => pictures(server).length).toBe(1)
    await expect(dialog.locator('.ocr-footer').getByRole('status')).toHaveText('Recognizing with E2E provider · gemini-3.5-flash-lite…')
    await dialog.getByRole('button', { name: 'Stop recognition', exact: true }).click()
    await expect.poll(() => pictures(server)[0]!.aborted).toBe(true)
    await run.click()
    await expect(dialog.getByRole('textbox', { name: 'Review text' })).toHaveValue(`Picture ${size[1]}x${size[2]}`)
    expect(server.requests).toHaveLength(2)
})

test('capture for the side panel follows the same rules, then closes', async ({ configureProvider, context, extensionId, serviceWorker, openFixturePage, server }, info) => {
    await configureProvider({ apiKey: 'sk-session', language: 'en', ocr: { model: MODEL, useModel: true } })
    const page = await openFixturePage()
    const native = await nativeSidePanel(context, extensionId)
    const windowId = await serviceWorker.evaluate(async () => (await chrome.windows.getCurrent()).id!)
    try {
        await native.trigger(page)
        await expect.poll(async () => (await native.contexts()).length).toBe(1)
        const words = await preparePage(page), panel = await native.panel(windowId)
        const select = 'document.querySelector(\'button[aria-label="Select on page"]\')'
        await expect.poll(() => panel.evaluate<boolean>(`!!${select} && !${select}.disabled`)).toBe(true)
        await panel.evaluate(`${select}.click()`)
        const frame = await overlayFrame(page, extensionId)
        // Half the words keep the status line inside the tab, which the panel narrowed.
        server.holdNextStream('before-response')
        await drawAround(page, frame, { ...words, width: words.width / 2 })
        await expect(frame.locator('.region-status')).toHaveText(`Recognizing with ${RECEIVER}…`)
        await expect.poll(() => pictures(server).length).toBe(1)
        await moveBox(page, frame)
        await expect(frame.locator('.region-status')).toContainText('The area was adjusted')
        await expect.poll(() => pictures(server)[0]!.aborted).toBe(true)
        await page.screenshot({ path: info.outputPath('panel-status.png') })
        const size = await boxSize(frame)
        await frame.locator('.region-status').getByRole('button', { name: 'Recognize again', exact: true }).click()
        await expect.poll(() => panel.evaluate<string>('document.querySelector("#workbench-input").value')).toBe(`Picture ${size}`)
        await expect(host(page)).toHaveCount(0)
        expect(pictures(server)).toHaveLength(2)
        expect(server.requests).toHaveLength(2)
    } finally { await native.dispose() }
})

test('only the overlay and the side panel may send a picture', async ({ context, configureProvider, extensionId, server }) => {
    await configureProvider({ apiKey: 'sk-session', ocr: { model: MODEL } })
    const page = await context.newPage()
    const answer = async (path: string) => {
        await page.goto(`chrome-extension://${extensionId}/${path}`)
        return page.evaluate(({ target }) => new Promise<string>((done) => {
            const port = chrome.runtime.connect({ name: 'recognition.v1' })
            port.onMessage.addListener((message: { type: string }) => done(message.type))
            port.onDisconnect.addListener(() => done('disconnected'))
            const canvas = document.createElement('canvas'); canvas.width = 40; canvas.height = 40
            port.postMessage({ version: 1, type: 'recognition.start', payload: { ...target, image: { mimeType: 'image/png', data: canvas.toDataURL('image/png').split(',')[1] } } })
        }), { target: MODEL })
    }
    expect(await answer('options.html')).toBe('disconnected')
    expect(pictures(server)).toHaveLength(0)
    expect(await answer('sidepanel.html')).toBe('recognition.completed')
    expect(pictures(server)).toHaveLength(1)
})
