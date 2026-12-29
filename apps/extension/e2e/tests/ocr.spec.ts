import type { BrowserContext, Page } from '@playwright/test'
import type { Settings, WorkbenchSession } from '@limid/contracts'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test } from '../fixtures/extension'
import { timerClockSource } from '../fixtures/timer-clock'
import { nativePublicRows } from '../fixtures/backup-snapshot'
import { choosePageSelect } from '../fixtures/page-controls'

const sample = resolve(import.meta.dirname, '../fixtures/ocr.png')
const trigger = (page: Page) => page.getByRole('button', { name: 'Recognize text in image' })
const run = (page: Page) => page.getByRole('button', { name: 'Recognize text', exact: true })
const accept = (page: Page) => page.getByRole('button', { name: 'Use as source' })
const advance = (page: Page, ms: number) => page.evaluate(`globalThis.__testTimerClock.runFor(${ms})`)
async function panel(context: BrowserContext, id: string) {
    const page = await context.newPage()
    await page.addInitScript(timerClockSource([250, 60_000]))
    await page.goto(`chrome-extension://${id}/sidepanel.html`)
    await expect(page.locator('.source-heading button').first()).toBeEnabled()
    return page
}

for (const variant of [
    { language: 'en', theme: 'light', fontSize: 'default', width: 380, height: 820, zoom: 1 },
    { language: 'zh-CN', theme: 'dark', fontSize: 'large', width: 321, height: 550, zoom: 1.125 },
] as const) test(`corner alignment and modal language menu: ${variant.language}`, async ({ context, extensionId, configureProvider, server }) => {
    await configureProvider({ apiKey: 'sk-ok', language: variant.language, theme: variant.theme, fontSize: variant.fontSize })
    const page = await panel(context, extensionId)
    await page.setViewportSize({ width: variant.width, height: variant.height })
    await page.evaluate(zoom => { document.documentElement.style.zoom = String(zoom) }, variant.zoom)
    await page.locator('.source-heading button').first().click()
    const dialog = page.locator('dialog'), canvas = dialog.locator('canvas'), area = dialog.locator('.ocr-pixels > span')
    await dialog.locator('input[type=file]').setInputFiles(sample)
    await expect(dialog.locator('[data-corner]')).toHaveCount(4)
    await expect(dialog.locator('.ocr-preview-caption')).toContainText(variant.language === 'en' ? 'Drag the area to move it, or drag the corners to resize it' : '拖动选区可整体移动，拖动四角调整大小')
    const alignment = async () => dialog.evaluate((element, zoom) => {
        const canvas = element.querySelector('canvas')!.getBoundingClientRect(), file = element.querySelector('.ocr-file')!.getBoundingClientRect()
        const box = element.querySelector('.ocr-pixels > span')!.getBoundingClientRect()
        const inset = Number.parseFloat(getComputedStyle(element.querySelector('.ocr-frame')!).getPropertyValue('--ocr-selection-stroke')) * zoom / 2
        return { edges: [Math.abs(canvas.left - file.left), Math.abs(canvas.right - file.right)], corners: [...element.querySelectorAll<HTMLElement>('[data-corner]')].map(handle => {
            const bounds = handle.getBoundingClientRect(), corner = handle.dataset.corner!
            return [Math.abs(bounds.x + bounds.width / 2 - (corner.endsWith('right') ? box.right - inset : box.left + inset)),
                Math.abs(bounds.y + bounds.height / 2 - (corner.startsWith('bottom') ? box.bottom - inset : box.top + inset))]
        }) }
    }, variant.zoom)
    const assertAlignment = async () => { const values = await alignment(); for (const distance of [...values.edges, ...values.corners.flat()]) expect(distance).toBeLessThan(.05) }
    await assertAlignment()
    await canvas.scrollIntoViewIfNeeded()
    const before = await area.boundingBox(), bounds = (await canvas.boundingBox())!
    await page.mouse.move(bounds.x + bounds.width * .4, bounds.y + bounds.height * .4); await page.mouse.down()
    await page.mouse.move(bounds.x + bounds.width * .6, bounds.y + bounds.height * .6); await page.mouse.up()
    expect(await area.boundingBox()).toEqual(before)
    const handle = dialog.locator('[data-corner="top-left"]'), corner = (await handle.boundingBox())!
    const start = { x: corner.x + corner.width / 2, y: corner.y + corner.height / 2 }
    await page.mouse.move(start.x, start.y)
    expect(await handle.evaluate(node => node.matches(':hover'))).toBe(true)
    await expect(handle).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    expect(await dialog.evaluate(node => { const probe = document.createElement('i'); probe.style.color = 'var(--accent)'; node.append(probe); const { color } = getComputedStyle(probe); probe.remove(); return color })).toBe(await handle.evaluate(node => getComputedStyle(node, '::after').backgroundColor))
    await page.mouse.down()
    await page.mouse.move(start.x + bounds.width * .1, start.y + bounds.height * .1); await page.mouse.up()
    await expect.poll(async () => (await area.boundingBox())!.width).toBeLessThan(before!.width)
    await assertAlignment()
    const language = dialog.getByRole('combobox', { name: variant.language === 'en' ? 'Recognition language' : '识别语言' })
    await language.click()
    const menu = dialog.getByRole('listbox')
    await expect(menu).toBeVisible()
    await expect(menu.getByRole('option')).toHaveCount(2)
    await page.keyboard.press('Escape')
    await expect(menu).toBeHidden(); await expect(dialog).toBeVisible(); await expect(language).toBeFocused()
    await choosePageSelect(language, 'en')
    await expect(language).toHaveAttribute('data-value', 'en')
    await language.press('ArrowDown'); await expect(menu).toBeVisible()
    await page.keyboard.press('Home'); await expect(menu.getByRole('option').first()).toBeFocused(); await page.keyboard.press('Enter')
    await expect(menu).toBeHidden(); await expect(language).toHaveAttribute('data-value', 'zh-Hans+en')
    await expect(dialog).toBeVisible()
    await page.setViewportSize({ width: 320, height: 220 })
    const layout = await dialog.evaluate(root => ({
        languageBottom: root.querySelector('.ocr-language')!.getBoundingClientRect().bottom,
        footerTop: root.querySelector('.ocr-footer')!.getBoundingClientRect().top,
        scrollable: root.scrollHeight > root.clientHeight,
    }))
    expect(layout.scrollable).toBe(true)
    expect(layout.footerTop).toBeGreaterThanOrEqual(layout.languageBottom)
    await dialog.locator('.ocr-link').click()
    await expect(dialog.locator('.ocr-import')).toBeFocused()
    await dialog.locator('.ocr-actions button').click()
    await language.click({ trial: true })
    await dialog.locator('.ocr-actions .primary').click({ trial: true })
    await dialog.locator('.ocr-header button').click()
    await expect(dialog).toHaveCount(0)
    expect(server.requests).toHaveLength(0)
})
async function draft(page: Page) {
    return page.evaluate(async () => {
        const key = 'workbench.window.' + String((await chrome.windows.getCurrent()).id)
        return ((await chrome.storage.session.get(key))[key] as WorkbenchSession | undefined)?.draft
    })
}
async function choose(page: Page) {
    await trigger(page).click()
    await page.locator('dialog input[type=file]').setInputFiles(sample)
    await expect(run(page)).toBeEnabled()
}

test('four corners alone resize the preset frame, clamp to 30 × 30 and align the canvas with content', async ({ context, extensionId, server }) => {
    const page = await panel(context, extensionId)
    await page.setViewportSize({ width: 380, height: 820 })
    await trigger(page).click()
    const image = await page.evaluate(() => {
        const canvas = document.createElement('canvas'); canvas.width = 60; canvas.height = 60
        const ctx = canvas.getContext('2d')!; ctx.fillStyle = 'white'; ctx.fillRect(0, 0, 60, 60)
        return canvas.toDataURL().split(',')[1]!
    })
    await page.locator('dialog input[type=file]').setInputFiles({ name: 'sixty.png', mimeType: 'image/png', buffer: Buffer.from(image, 'base64') })
    await expect(page.locator('.ocr-corner:enabled')).toHaveCount(4)
    const canvas = page.locator('dialog canvas')
    const geometry = await canvas.evaluate(element => {
        const area = element.closest('.ocr-content')!, style = getComputedStyle(area), box = element.getBoundingClientRect(), outer = area.getBoundingClientRect()
        return { left: box.left, right: box.right, expectedLeft: outer.left + Number.parseFloat(style.paddingLeft), expectedRight: outer.left + area.clientWidth - Number.parseFloat(style.paddingRight),
            padding: getComputedStyle(element.closest('.ocr-image')!).padding, background: getComputedStyle(element.closest('.ocr-image')!).backgroundColor }
    })
    expect(Math.abs(geometry.left - geometry.expectedLeft)).toBeLessThan(.1)
    expect(Math.abs(geometry.right - geometry.expectedRight)).toBeLessThan(.1)
    expect(geometry.padding).toBe('0px'); expect(geometry.background).toBe('rgba(0, 0, 0, 0)')
    const full = await page.locator('.ocr-pixels > span').getAttribute('style'), bounds = (await canvas.boundingBox())!
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2); await page.mouse.down()
    await page.mouse.move(bounds.x + bounds.width / 3, bounds.y + bounds.height / 3); await page.mouse.up()
    expect(await page.locator('.ocr-pixels > span').getAttribute('style')).toBe(full)
    for (const [corner, dx, dy] of [['top-left', 2, 2], ['top-right', -2, 2], ['bottom-left', 2, -2], ['bottom-right', -2, -2]] as const) {
        const grip = page.locator(`[data-corner="${corner}"]`), box = (await grip.boundingBox())!
        const x = box.x + box.width / 2, y = box.y + box.height / 2
        await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + dx / 60 * bounds.width, y + dy / 60 * bounds.height); await page.mouse.up()
    }
    await expect(page.locator('.ocr-preview-caption')).toContainText('52 × 52 px')
    const bottomRight = page.locator('[data-corner="bottom-right"]')
    for (let step = 0; step < 3; step++) { await bottomRight.press('Shift+ArrowLeft'); await bottomRight.press('Shift+ArrowUp') }
    await expect(page.locator('.ocr-preview-caption')).toContainText('30 × 30 px')
    const minimum = await page.locator('.ocr-pixels > span').getAttribute('style')
    await bottomRight.press('ArrowLeft'); await bottomRight.press('ArrowUp')
    expect(await page.locator('.ocr-pixels > span').getAttribute('style')).toBe(minimum)
    expect(server.requests).toHaveLength(0)
})

test('changing an image restores native paste and an empty file choice keeps the dialog and previous correction', async ({ context, extensionId, server }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    const page = await panel(context, extensionId)
    await page.bringToFront(); await choose(page); await run(page).click()
    const field = page.getByRole('textbox', { name: 'Review text', exact: true })
    await expect(field).not.toHaveValue(''); await field.fill('Keep my corrected text')
    await page.getByRole('button', { name: 'Back to selection' }).click(); await page.getByRole('button', { name: 'Change image', exact: true }).click()
    const paste = page.locator('.ocr-import'); await expect(paste).toBeFocused()
    const created = page.waitForEvent('filechooser'); await page.getByRole('button', { name: 'Choose image', exact: true }).click()
    await (await created).setFiles([])
    await expect(page.locator('dialog')).toBeVisible(); await expect(paste).toBeVisible()
    await page.getByRole('button', { name: 'Cancel change', exact: true }).click()
    await page.getByRole('button', { name: 'Continue review' }).click(); await expect(field).toHaveValue('Keep my corrected text')
    await page.getByRole('button', { name: 'Back to selection' }).click(); await page.getByRole('button', { name: 'Change image', exact: true }).click()
    await page.evaluate(async data => {
        const bytes = Uint8Array.from(atob(data), char => char.charCodeAt(0))
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': new Blob([bytes], { type: 'image/png' }) })])
    }, readFileSync(sample).toString('base64'))
    page.once('dialog', prompt => void prompt.accept())
    await paste.press('Control+v')
    await expect(run(page)).toBeEnabled(); await expect(paste).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Continue review' })).toHaveCount(0)
    await expect(page.locator('.ocr-corner')).toHaveCount(4)
    expect(server.requests).toHaveLength(0)
})

test('file chooser and drop use the same import, with four removed regions absent and failed replacements intact', async ({ context, extensionId, server }) => {
    const page = await panel(context, extensionId)
    await trigger(page).click()
    const dialog = page.locator('dialog'), created = page.waitForEvent('filechooser')
    await dialog.getByRole('button', { name: 'Choose image', exact: true }).click()
    await (await created).setFiles(sample)
    await expect(run(page)).toBeEnabled()
    await run(page).click()
    const field = dialog.getByRole('textbox', { name: 'Review text', exact: true })
    await expect(field).not.toHaveValue('')
    await field.fill('Corrections stay.\nSecond line.')
    await dialog.getByRole('button', { name: 'Back to selection' }).click()
    await dialog.locator('input[type=file]').setInputFiles({ name: 'corrupt.png', mimeType: 'image/png', buffer: Buffer.from('broken') })
    await expect(dialog.getByRole('status')).toContainText('Choose one intact PNG')
    await expect(dialog.locator('canvas')).toHaveAttribute('width', '500')
    await dialog.locator('input[type=file]').setInputFiles([])
    await dialog.getByRole('button', { name: 'Continue review' }).click()
    await expect(field).toHaveValue('Corrections stay.\nSecond line.')
    await dialog.locator('summary').click()
    const before = await dialog.locator('.ocr-pixels > span').getAttribute('style')
    await expect(dialog.locator('.ocr-corner')).toHaveCount(0)
    expect(await dialog.locator('.ocr-pixels > span').getAttribute('style')).toBe(before)
    await expect(field).toHaveValue('Corrections stay.\nSecond line.')
    for (const selector of ['input[type=number]', 'input[type=checkbox]', '.ocr-fields', 'ol', '[role=progressbar]', 'progress']) await expect(dialog.locator(selector)).toHaveCount(0)
    for (const name of ['Select all', 'Adjust selection', 'Full image', 'Selected area']) await expect(dialog.getByText(name, { exact: true })).toHaveCount(0)
    await expect(dialog).not.toContainText('You decide when to translate')
    await expect(dialog).not.toContainText('The text will be saved as a side panel draft')
    await page.keyboard.press('Escape'); await trigger(page).click()
    const png = readFileSync(sample).toString('base64')
    const transfer = await page.evaluateHandle(data => {
        const transfer = new DataTransfer(), bytes = Uint8Array.from(atob(data), char => char.charCodeAt(0))
        transfer.items.add(new File([bytes], 'dropped.png', { type: 'image/png' })); return transfer
    }, png)
    await dialog.locator('.ocr-import').dispatchEvent('dragover', { dataTransfer: transfer })
    await dialog.locator('.ocr-import').dispatchEvent('drop', { dataTransfer: transfer })
    await expect(run(page)).toBeEnabled()
    await expect(dialog.locator('.ocr-filename')).toHaveText('dropped.png')
    await transfer.dispose()
    expect(server.requests).toHaveLength(0)
})

test('offline crop, correction, draft navigation and explicit translation', async ({ context, configureProvider, extensionId, server, serviceWorker }) => {
    await configureProvider({ apiKey: 'sk-ok', fontSize: 'large', theme: 'dark' })
    const requests: string[] = []
    context.on('request', request => { if (/ImageReader|\/ocr\/|\/ocr-worker\.js$/.test(request.url())) requests.push(request.url()) })
    const page = await panel(context, extensionId)
    await page.setViewportSize({ width: 321, height: 550 })
    await page.evaluate(() => { document.documentElement.style.zoom = '1.125' })
    const source = page.locator('#workbench-input')
    await source.fill('Keep my draft.')
    await advance(page, 249)
    expect((await draft(page))?.text).not.toBe('Keep my draft.')
    await advance(page, 1)
    await expect.poll(async () => (await draft(page))?.text).toBe('Keep my draft.')
    await context.setOffline(true)
    expect(requests).toEqual([])
    await trigger(page).click()
    const dialog = page.locator('dialog')
    await expect(dialog.locator('.ocr-import')).toBeFocused()
    await dialog.locator('input[type=file]').setInputFiles(sample)
    const preview = dialog.locator('canvas')
    await preview.scrollIntoViewIfNeeded()
    const box = (await preview.boundingBox())!
    const handle = dialog.locator('[data-corner="bottom-right"]'), handleBox = (await handle.boundingBox())!
    const start = { x: handleBox.x + handleBox.width / 2, y: handleBox.y + handleBox.height / 2 }
    await page.mouse.move(start.x, start.y)
    await page.mouse.down()
    await page.mouse.move(start.x, start.y - box.height * .34)
    await page.mouse.up()
    await expect(dialog.locator('.ocr-preview span')).toBeVisible()
    expect(requests.some(url => url.endsWith('ocr-worker.js'))).toBe(false)
    await run(page).click()
    const edit = dialog.locator('textarea')
    await expect(edit).toHaveValue(/中\s*文\s*翻\s*译\s*Hello World 123/)
    expect(await edit.inputValue()).not.toContain('OUTSIDE')
    expect(requests.filter(url => url.endsWith('.traineddata'))).toHaveLength(2)
    expect(requests.every(url => url.startsWith('chrome-extension://'))).toBe(true)
    await edit.press('Control+Enter')
    await edit.press('Control+[')
    await edit.fill('😀'.repeat(20_000))
    await expect(accept(page)).toBeEnabled()
    await edit.press('End')
    await edit.press('a')
    await expect(accept(page)).toBeDisabled()
    const corrected = 'Corrected line.\nSecond sentence.'
    await edit.fill(corrected)
    await dialog.getByRole('button', { name: 'Back to selection' }).click()
    page.once('dialog', prompt => void prompt.dismiss())
    await choosePageSelect(dialog.getByRole('combobox', { name: 'Recognition language' }), 'en')
    await dialog.getByRole('button', { name: 'Continue review' }).click()
    await expect(edit).toHaveValue(corrected)
    expect((await draft(page))?.text).toBe('Keep my draft.')
    expect(server.requests).toHaveLength(0)
    await accept(page).scrollIntoViewIfNeeded()
    expect(await dialog.evaluate(el => {
        const rect = el.getBoundingClientRect()
        return rect.x >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight && el.scrollWidth <= el.clientWidth
    })).toBe(true)
    await accept(page).click()
    await expect(source).toBeFocused()
    await expect.poll(async () => (await draft(page))?.text).toBe(corrected)
    await page.locator('.workbench-navigation button').first().click()
    await expect(source).toHaveValue('Keep my draft.')
    await page.locator('.workbench-navigation button').last().click()
    await expect(source).toHaveValue(corrected)
    await context.setOffline(false)
    expect(await serviceWorker.evaluate(() => indexedDB.databases())).toEqual([])
    expect(server.requests).toHaveLength(0)
    await page.getByRole('button', { name: 'Translate', exact: true }).click()
    await expect(page.locator('main')).toHaveAttribute('data-status', 'completed')
    expect(server.requests).toHaveLength(1)
    const body = server.requests[0]!.body as { messages: { role: string; content: string }[] }
    expect(body).toMatchObject({ model: 'gpt-4o-mini' })
    expect(body.messages.filter(m => m.role === 'user')).toEqual([{ role: 'user', content: corrected }])
    await expect.poll(() => serviceWorker.evaluate(async () => (await indexedDB.databases()).map(db => db.name))).toContain('limid')
    await expect.poll(async () => (await nativePublicRows(serviceWorker)).history.map(h => h.text)).toEqual([corrected])
    await advance(page, 249)
    expect((await draft(page))?.status).toBe('idle')
    await advance(page, 1)
    await expect.poll(async () => (await draft(page))?.status).toBe('completed')
    await page.reload()
    await expect(source).toHaveValue(corrected)
    await expect(page.locator('main')).toHaveAttribute('data-status', 'completed')
    await choose(page)
    await run(page).click()
    await accept(page).click()
    await page.locator('.workbench-navigation button').first().click()
    await expect(page.locator('main')).toHaveAttribute('data-status', 'completed')
    expect(server.requests).toHaveLength(1)
})

test('only the provider and language selection carry over from lookup and custom tasks', async ({ context, extensionId, configureProvider, server, serviceWorker }) => {
    await configureProvider({ apiKey: 'sk-ok' })
    await serviceWorker.evaluate(async () => {
        const settings = (await chrome.storage.local.get('settings')).settings as Settings
        settings.actions.push({ id: 'rewrite', kind: 'custom', name: 'Rewrite', userTemplate: 'Rewrite {{text}}', outputRenderingFormat: 'text', overrides: [] })
        await chrome.storage.local.set({ settings: { ...settings, revision: settings.revision + 1 } })
    })
    const page = await panel(context, extensionId)
    for (const original of [
        { text: 'The bank closed.', actionId: 'translate', contextualLookup: { start: 4, end: 8 } },
        { text: 'careful', actionId: 'translate', wordLookup: 'details', lookupSourceLanguage: 'en' },
        { text: 'Old custom task', actionId: 'rewrite' },
    ]) {
        await page.evaluate(async previous => {
            const key = 'workbench.window.' + String((await chrome.windows.getCurrent()).id)
            await chrome.storage.session.set({ [key]: { schemaVersion: 2, pending: { id: previous.text, createdAt: Date.now(), snapshot: { ...previous, providerId: 'e2e', modelId: 'gpt-4o-mini',
                sourceLanguage: 'auto', targetLanguage: 'fr', result: 'Old result', status: 'completed', outputRenderingFormat: 'text' } } } })
        }, original)
        await expect(page.locator('#workbench-input')).toHaveValue(original.text)
        await expect(page.locator('.translation-result')).toHaveText('Old result')
        await choose(page)
        await run(page).click()
        await page.locator('dialog textarea').fill('New source.')
        await accept(page).click()
        await expect.poll(() => draft(page)).toEqual({ text: 'New source.', actionId: 'translate', sourceLanguage: 'auto',
            targetLanguage: 'fr', providerId: 'e2e', modelId: 'gpt-4o-mini', status: 'idle', result: '', outputRenderingFormat: 'inherit' })
        await page.locator('.workbench-navigation button').first().click()
        await expect.poll(() => draft(page)).toMatchObject({ ...original, result: 'Old result' })
    }
    expect(server.requests).toHaveLength(0)
})

test('native paste, focus, keyboard crop and import without a provider', async ({ context, extensionId, server }) => {
    await context.grantPermissions(['clipboard-write', 'clipboard-read'])
    const page = await panel(context, extensionId)
    await page.bringToFront()
    await trigger(page).click()
    const paste = page.locator('.ocr-import')
    await expect(paste).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(page.getByRole('button', { name: 'Choose image', exact: true })).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(page.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(page.getByRole('button', { name: 'Close image recognition' })).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(trigger(page)).toBeFocused()
    await trigger(page).click()
    await expect(paste).toBeFocused()
    await page.evaluate(async data => {
        const bytes = Uint8Array.from(atob(data), c => c.charCodeAt(0))
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': new Blob([bytes], { type: 'image/png' }) })])
    }, readFileSync(sample).toString('base64'))
    await page.keyboard.press('Control+v')
    const preview = page.locator('dialog canvas')
    await expect(run(page)).toBeEnabled()
    const dimensions = await preview.evaluate((canvas: HTMLCanvasElement) => ({ width: canvas.width, height: canvas.height }))
    const bottomRight = page.locator('[data-corner="bottom-right"]')
    for (let height = 145; height < dimensions.height; height++) await bottomRight.press('ArrowUp')
    await expect(page.locator('.ocr-preview-caption')).toContainText(`${dimensions.width} × 145 px`)
    await choosePageSelect(page.getByRole('combobox', { name: 'Recognition language' }), 'en')
    await run(page).press('Enter')
    const edit = page.locator('dialog textarea')
    await expect(edit).toHaveValue(/Hello World/)
    expect(await edit.inputValue()).not.toContain('OUTSIDE')
    await page.evaluate(() => navigator.clipboard.writeText('Plain text.'))
    await edit.selectText()
    await edit.press('Control+v')
    await expect(edit).toHaveValue('Plain text.')
    await accept(page).click()
    await expect(page.locator('#workbench-input')).toHaveValue('Plain text.')
    await expect(page.locator('.workbench-navigation button').first()).toBeDisabled()
    await expect(page.getByRole('button', { name: 'Translate', exact: true })).toBeDisabled()
    expect(server.requests).toHaveLength(0)
})

test('the image reader can retry a failed lazy load without changing the draft', async ({ context, extensionId }) => {
    const page = await panel(context, extensionId)
    const source = page.locator('#workbench-input')
    await source.fill('Keep this draft')
    const inspector = await context.newCDPSession(page)
    await inspector.send('Network.enable')
    await inspector.send('Network.setBlockedURLs', { urls: ['*ImageReader*.js'] })
    await trigger(page).click()
    const retry = page.getByRole('button', { name: 'Loading failed. Retry' })
    await expect(retry).toBeVisible()
    await inspector.send('Network.setBlockedURLs', { urls: [] })
    await retry.click()
    await expect(page.locator('.ocr-import')).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(source).toHaveValue('Keep this draft')
    await expect(trigger(page)).toBeFocused()
    await inspector.detach()
})

test('real worker termination, deadline and late delivery after stop, close and handoff', async ({ context, extensionId, configureProvider, server }) => {
    await configureProvider({ apiKey: 'sk-ok' })
    const page = await panel(context, extensionId)
    // Hold the real worker's first input. Deliver both obsolete terminals through its captured listener after termination.
    await page.evaluate(() => {
        const calls: { terminated: boolean; release(): void }[] = []
        Object.assign(window, { calls })
        window.Worker = class extends Worker {
            slot = -1
            override postMessage(message: unknown) {
                if (!(message as { png: Blob }).png) throw Error()
                const listener = this.onmessage!
                this.slot = calls.push({ terminated: false, release: () => {
                    listener.call(this, new MessageEvent('message', { data: 'obsolete' }))
                    listener.call(this, new MessageEvent('message', { data: null }))
                } }) - 1
            }
            override terminate() {
                super.terminate()
                calls[this.slot]!.terminated = true
            }
        }
    })
    await choose(page)
    for (const [i, action] of ['timeout', 'stop', 'close', 'handoff'].entries()) {
        const created = page.waitForEvent('worker', w => w.url().endsWith('ocr-worker.js'))
        await run(page).click()
        const worker = await created
        const closed = worker.waitForEvent('close')
        await expect.poll(() => page.evaluate(`window.calls[${i}]?.terminated`)).toBe(false)
        await advance(page, 59_999)
        await expect(page.locator('dialog [role=status]')).toContainText('Recognizing locally')
        if (action === 'timeout') {
            await advance(page, 1)
            await expect(page.locator('dialog [role=status]')).toContainText('Timed out')
        } else if (action === 'stop') {
            await page.getByRole('button', { name: 'Stop recognition', exact: true }).click()
        } else if (action === 'close') await page.keyboard.press('Escape')
        else {
            await page.evaluate(async () => {
                const key = 'workbench.window.' + String((await chrome.windows.getCurrent()).id)
                await chrome.storage.session.set({ [key]: { schemaVersion: 2, pending: { id: 'incoming-ocr', createdAt: Date.now(),
                    snapshot: { text: 'Incoming work', sourceLanguage: 'auto', targetLanguage: 'ja', actionId: 'translate', status: 'idle', result: '', outputRenderingFormat: 'inherit' } } } })
            })
            await expect(page.locator('#workbench-input')).toHaveValue('Incoming work')
        }
        await closed
        expect(await page.evaluate(`window.calls[${i}].terminated`)).toBe(true)
        await page.evaluate(`window.calls[${i}].release()`)
        await advance(page, 60_001)
        await expect(page.locator('dialog textarea')).toHaveCount(0)
        if (action === 'stop') await expect(page.locator('dialog [role=status]')).toContainText('Stopped')
        if (action === 'close') await choose(page)
    }
    await expect(page.locator('dialog')).toHaveCount(0)
    await expect(page.locator('#workbench-input')).toHaveValue('Incoming work')
    expect(server.requests).toHaveLength(0)
})

test('the preview follows JPEG orientation and the cropped PNG excludes transparent margins and outside pixels', async ({ context, extensionId, server }) => {
    const page = await panel(context, extensionId)
    await trigger(page).click()
    const input = page.locator('dialog input[type=file]')
    const jpeg = await page.evaluate(() => {
        const canvas = document.createElement('canvas')
        canvas.width = 80; canvas.height = 40
        const ctx = canvas.getContext('2d')!
        ctx.fillStyle = 'blue'; ctx.fillRect(0, 0, 80, 40)
        ctx.fillStyle = 'red'; ctx.fillRect(0, 0, 20, 20)
        const bytes = Uint8Array.from(atob(canvas.toDataURL('image/jpeg', 1).split(',')[1]!), c => c.charCodeAt(0))
        // EXIF orientation 6: the decoded 80 x 40 JPEG becomes a 40 x 80 bitmap.
        const exif = [255, 225, 0, 34, 69, 120, 105, 102, 0, 0, 73, 73, 42, 0, 8, 0, 0, 0,
            1, 0, 18, 1, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0, 0, 0, 0, 0]
        return [...bytes.slice(0, 2), ...exif, ...bytes.slice(2)]
    })
    await input.setInputFiles({ name: 'rotated.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(jpeg) })
    const preview = page.locator('dialog canvas')
    await expect(preview).toHaveAttribute('width', '40')
    await expect(preview).toHaveAttribute('height', '80')
    const colors = await preview.evaluate((canvas: HTMLCanvasElement) => {
        const ctx = canvas.getContext('2d')!
        return [Array.from(ctx.getImageData(30, 10, 1, 1).data), Array.from(ctx.getImageData(10, 70, 1, 1).data)]
    })
    expect(colors[0]![0]).toBeGreaterThan(240)
    expect(colors[0]![2]).toBeLessThan(15)
    expect(colors[1]![2]).toBeGreaterThan(240)

    const png = await page.evaluate(() => {
        const canvas = document.createElement('canvas')
        canvas.width = 60; canvas.height = 60
        const ctx = canvas.getContext('2d')!
        ctx.fillStyle = 'red'; ctx.fillRect(0, 0, 60, 60)
        ctx.clearRect(12, 12, 36, 36)
        ctx.fillStyle = 'black'; ctx.fillRect(24, 24, 12, 12)
        return canvas.toDataURL().split(',')[1]!
    })
    await input.setInputFiles({ name: 'transparent.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') })
    await expect(preview).toHaveAttribute('width', '60')
    const topLeft = page.locator('[data-corner="top-left"]'), bottomRight = page.locator('[data-corner="bottom-right"]')
    for (let step = 0; step < 12; step++) { await topLeft.press('ArrowRight'); await topLeft.press('ArrowDown'); await bottomRight.press('ArrowLeft'); await bottomRight.press('ArrowUp') }
    await expect(page.locator('.ocr-preview-caption')).toContainText('36 × 36 px')
    // Establish a releasable input hold before recognition starts; inspect the actual encoded crop.
    await page.evaluate(() => {
        window.Worker = class extends Worker {
            override postMessage(message: unknown) {
                Object.assign(window, { cropHold: { png: (message as { png: Blob }).png, release: () => super.postMessage(message) } })
            }
        }
    })
    const created = page.waitForEvent('worker', worker => worker.url().endsWith('ocr-worker.js'))
    await run(page).click()
    const worker = await created
    const closed = worker.waitForEvent('close')
    await page.waitForFunction(() => 'cropHold' in window)
    const cropped = await page.evaluate(async () => {
        const { png } = (window as unknown as { cropHold: { png: Blob } }).cropHold
        const bitmap = await createImageBitmap(png)
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
        const ctx = canvas.getContext('2d')!
        ctx.drawImage(bitmap, 0, 0)
        const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data
        const outsideRed = pixels.some((red, index) => index % 4 === 0 && red > 150 && pixels[index + 1]! < 100)
        const result = { width: bitmap.width, height: bitmap.height, corner: Array.from(pixels.slice(0, 4)), outsideRed,
            center: Array.from(ctx.getImageData(36, 36, 1, 1).data) }
        bitmap.close()
        return result
    })
    expect(cropped).toEqual({ width: 72, height: 72, corner: [255, 255, 255, 255], outsideRed: false, center: [0, 0, 0, 255] })
    await page.getByRole('button', { name: 'Stop recognition', exact: true }).click()
    await closed
    await page.evaluate('window.cropHold.release()')
    await advance(page, 60_001)
    await expect(page.locator('dialog [role=status]')).toContainText('Stopped')
    await expect(page.locator('dialog textarea')).toHaveCount(0)
    expect(server.requests).toHaveLength(0)
})
