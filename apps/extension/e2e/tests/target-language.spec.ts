import type { Settings } from '@limid/contracts'
import type { Page, Worker } from '@playwright/test'
import { card, expect, resizeViewport, selectElementText, test, trigger } from '../fixtures/extension'

/** Switching the target on the selection card. The area card is covered in region-capture.spec.ts. */
const MIXED = '利用 E4B Thinking 心理推导驱动 NPC'
const target = (page: Page) => card(page).locator('.ai-card__target')
const menu = (page: Page) => card(page).locator('.ai-card__menu')
const direction = (page: Page) => card(page).locator('.result-language')

const targetSetting = (worker: Worker) => worker.evaluate(async () => ((await chrome.storage.local.get('settings')).settings as Settings).translation.targetLanguage)
async function automatic(worker: Worker): Promise<void> {
    await worker.evaluate(async () => {
        const settings = (await chrome.storage.local.get('settings')).settings as Settings
        settings.revision++
        settings.translation = { sourceLanguage: 'auto', targetLanguage: 'auto', autoTargets: { first: 'zh-Hans', second: 'en' } }
        await chrome.storage.local.set({ settings })
    })
}
async function translateText(page: Page, text: string): Promise<void> {
    await page.locator('#para').evaluate((node, value) => { node.textContent = value }, text)
    await selectElementText(page, '#para')
    await trigger(page).click()
    await expect(card(page)).toHaveAttribute('data-status', 'completed')
}

test('a mixed sentence goes to English; a picked target reaches the server, history and Back, and ends with the text', async ({ configureProvider, context, extensionId, openFixturePage, server, serviceWorker }) => {
    await configureProvider({ apiKey: 'sk-target', language: 'en' })
    await automatic(serviceWorker)
    const page = await openFixturePage()
    await translateText(page, MIXED)
    await expect(direction(page)).toHaveAttribute('data-target-language', 'en')
    expect(JSON.stringify(server.requests[0]!.body)).toContain('English')

    // The list opens at the current choice; typing finds a language.
    await target(page).click()
    await expect(menu(page).locator('[aria-current=true]')).toBeFocused()
    await expect(menu(page).locator('[aria-current=true]')).toHaveAttribute('data-value', 'auto')
    await page.keyboard.press('j')
    await expect(menu(page).locator('[data-value=ja]')).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(menu(page)).toHaveCount(0)
    await expect(direction(page)).toHaveAttribute('data-target-language', 'ja')
    await expect(card(page)).toHaveAttribute('data-status', 'completed')
    expect(server.requests).toHaveLength(2)
    expect(JSON.stringify(server.requests[1]!.body)).toContain('Japanese')
    expect(JSON.stringify(server.requests[1]!.body)).toContain(MIXED)

    const extensionPage = await context.newPage()
    await extensionPage.goto(`chrome-extension://${extensionId}/options.html`)
    const history = await extensionPage.evaluate(async () => {
        const reply: { payload: { items: { targetLanguage: string }[] } } = await chrome.runtime.sendMessage({ version: 1, type: 'history.list', payload: { limit: 10 } })
        return reply.payload.items.map(item => item.targetLanguage).sort()
    })
    expect(history).toEqual(['en', 'ja'])
    await page.bringToFront()

    await card(page).getByRole('button', { name: 'Back', exact: true }).click()
    await expect(direction(page)).toHaveAttribute('data-target-language', 'en')
    await card(page).getByRole('button', { name: 'Forward', exact: true }).click()
    await expect(direction(page)).toHaveAttribute('data-target-language', 'ja')
    expect(server.requests).toHaveLength(2)

    // Escape closes the list first, and the card stays.
    await target(page).click()
    await page.keyboard.press('Escape')
    await expect(menu(page)).toHaveCount(0)
    await expect(target(page)).toBeFocused()

    await card(page).getByRole('button', { name: 'Close', exact: true }).click()
    await translateText(page, 'The device is ready.')
    await expect(direction(page)).toHaveAttribute('data-target-language', 'zh-Hans')
    await expect(target(page)).toHaveAttribute('data-value', 'auto')
    expect(server.requests).toHaveLength(3)
    expect(await targetSetting(serviceWorker)).toBe('auto')
})

test('a word saved after switching keeps the picked language', async ({ configureProvider, context, extensionId, openFixturePage, serviceWorker }) => {
    await configureProvider({ apiKey: 'sk-target', language: 'en' })
    await automatic(serviceWorker)
    const page = await openFixturePage()
    await translateText(page, 'device')
    await target(page).click()
    await menu(page).locator('[data-value=ja]').click()
    await expect(direction(page)).toHaveAttribute('data-target-language', 'ja')
    await expect(card(page)).toHaveAttribute('data-status', 'completed')
    await card(page).getByTitle('Save to vocabulary', { exact: true }).click()
    const extensionPage = await context.newPage()
    await extensionPage.goto(`chrome-extension://${extensionId}/options.html`)
    await expect.poll(() => extensionPage.evaluate(async () => {
        const reply: { payload: { items: { term: string; targetLanguage: string }[] } } = await chrome.runtime.sendMessage({ version: 1, type: 'vocabulary.list', payload: { limit: 10 } })
        return reply.payload.items.map(({ term, targetLanguage }) => ({ term, targetLanguage }))
    })).toEqual([{ term: 'device', targetLanguage: 'ja' }])
})

test('dragging the target button moves the card; a still press opens its list', async ({ configureProvider, openFixturePage, server, serviceWorker }) => {
    await configureProvider({ apiKey: 'sk-target', language: 'en' })
    await automatic(serviceWorker)
    const page = await openFixturePage()
    await translateText(page, 'The device is ready.')
    const before = (await card(page).boundingBox())!, button = (await target(page).boundingBox())!
    const start = { x: button.x + button.width / 2, y: button.y + button.height / 2 }
    await page.mouse.move(start.x, start.y)
    await page.mouse.down()
    // One fast movement straight out of the card.
    await page.mouse.move(start.x + 260, start.y + 180)
    await page.mouse.up()
    await expect.poll(async () => { const box = (await card(page).boundingBox())!; return [Math.round(box.x - before.x), Math.round(box.y - before.y)] }).toEqual([260, 180])
    await expect(menu(page)).toHaveCount(0)
    await page.mouse.down()
    await page.mouse.move(start.x + 262, start.y + 181)
    await page.mouse.up()
    await expect(menu(page)).toBeVisible()
    expect(server.requests).toHaveLength(1)
})

for (const variant of [
    { name: 'standard zh light', language: 'zh-CN', theme: 'light', layout: 'standard', fontSize: 'default', width: 900, low: false, text: MIXED, source: true },
    { name: 'compact zh dark', language: 'zh-CN', theme: 'dark', layout: 'compact', fontSize: 'default', width: 900, low: false, text: '这台设备已经准备好了。', source: true },
    { name: 'standard en dark near the bottom', language: 'en', theme: 'dark', layout: 'standard', fontSize: 'default', width: 900, low: true, text: 'The device is ready.', source: false },
    { name: 'compact en light large', language: 'en', theme: 'light', layout: 'compact', fontSize: 'large', width: 900, low: false, text: 'The device is ready.', source: false },
    { name: 'standard zh light large in 320 px', language: 'zh-CN', theme: 'light', layout: 'standard', fontSize: 'large', width: 320, low: false, text: '设备准备好了', source: false },
] as const) test(`the target button stays in the title bar and its list inside the page: ${variant.name}`, async ({ configureProvider, openFixturePage, serviceWorker }, info) => {
    await configureProvider({ apiKey: 'sk-target', language: variant.language, theme: variant.theme, fontSize: variant.fontSize, quickCard: { layout: variant.layout, startPinned: true } })
    await automatic(serviceWorker)
    const page = await openFixturePage()
    await resizeViewport(page, { width: variant.width, height: 640 })
    if (variant.low) await page.locator('#para').evaluate(node => { (node as HTMLElement).style.cssText = 'position:fixed;left:48px;top:590px;margin:0' })
    await translateText(page, variant.text)
    await expect(target(page)).toBeEnabled()
    const measure = () => card(page).evaluate(node => {
        const box = (selector: string) => { const { left, top, right, bottom } = node.querySelector(selector)!.getBoundingClientRect(); return { left, top, right, bottom } }
        const header = node.querySelector('.ai-card__header')!
        return { overflow: header.scrollWidth - header.clientWidth, header: box('.ai-card__header'), button: box('.ai-card__target'), picker: box('.ai-card__action'),
            actions: box('.ai-card__header-actions'), from: box('.ai-card__from'), list: node.querySelector('.ai-card__menu') ? box('.ai-card__menu') : undefined }
    })
    const closed = await measure()
    expect(closed.overflow).toBe(0)
    expect(closed.button.left).toBeGreaterThanOrEqual(closed.picker.right)
    expect(closed.button.right).toBeLessThanOrEqual(closed.actions.left)
    expect(closed.button.top).toBeGreaterThanOrEqual(closed.header.top)
    expect(closed.button.bottom).toBeLessThanOrEqual(closed.header.bottom)
    // The source is shown completely beside the button or, without room, not at all.
    if (variant.source) expect(closed.from.right).toBeLessThanOrEqual(closed.button.left + 3)
    else expect(closed.from.top >= closed.button.bottom || closed.from.bottom <= closed.button.top).toBe(true)
    await page.screenshot({ path: info.outputPath('card.png') })

    await target(page).click()
    await expect(menu(page)).toBeVisible()
    const { list, header } = await measure()
    expect(list!.left).toBeGreaterThanOrEqual(header.left)
    expect(list!.right).toBeLessThanOrEqual(header.right)
    expect(list!.top).toBeGreaterThanOrEqual(0)
    expect(list!.bottom).toBeLessThanOrEqual(640)
    if (variant.low) expect(list!.bottom).toBeLessThan(header.bottom)
    else expect(list!.top).toBeGreaterThan(header.top)
    expect(await menu(page).evaluate(node => node.scrollHeight > node.clientHeight && node.scrollWidth === node.clientWidth)).toBe(true)
    await page.keyboard.press('End')
    await expect(menu(page).locator('button').last()).toBeFocused()
    await expect(menu(page).locator('button').last()).toBeInViewport()
    await page.screenshot({ path: info.outputPath('menu.png') })
})
