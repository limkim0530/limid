import type { Locale, Settings, SiteOverride, Theme } from '@limid/contracts'
import type { BrowserContext, Frame, Locator, Page, Worker } from '@playwright/test'
import { optionsMessages } from '../../src/i18n/messages/options'
import { card, expect, resizeViewport, selectElementText, trigger, waitForKernelReady } from '../fixtures/extension'
import { startFixtureServer, type FixtureServer, type RecordedRequest } from '../fixtures/fixture-server'
import { frameCard, openFrameCard, selectFrameText, waitForFrameKernelReady } from '../fixtures/frame-context'
import { test as base } from '../fixtures/frame-test'
import { nativeSidePanel } from '../fixtures/native-side-panel'
import { chooseSettingsDestination } from '../fixtures/options-navigation'
import { choosePageSelect, pageSelectOptions } from '../fixtures/page-controls'

/**
 * A provider and model per site. Two loopback servers stand for two providers, so every
 * assertion about where a text went is an assertion about which server received it.
 */
const SECOND = { name: 'Second provider', key: 'sk-second', model: 'second-large' }
const LONG_MODEL = 'vendor/second-large-instruct-2026-12-preview-with-a-very-long-model-identifier-that-cannot-fit-in-one-line'

const test = base.extend<{ second: FixtureServer }>({
    // eslint-disable-next-line no-empty-pattern -- Playwright reads the fixture names from this pattern.
    second: async ({}, use) => {
        const server = await startFixtureServer()
        try { await use(server) } finally { await server.close() }
    },
})
test.use({ nativeSidePanel: true })

interface E2EHooks {
    contextMenuClick: (info: unknown, tab: unknown) => Promise<void> | undefined
    command: (command: string, tab: unknown) => Promise<void> | undefined
}

const stored = (page: Page) => page.evaluate(async () => (await chrome.storage.local.get('settings')).settings as Settings)
const modelOf = (request: RecordedRequest | undefined) => (request?.body as { model?: string } | undefined)?.model
const siteNote = (page: Page) => card(page).locator('.ai-card__site-model')
const preference = (page: Page, pattern: string) => page.getByRole('group', { name: pattern, exact: true })
const modelSelect = (page: Page, pattern: string, locale: Locale = 'en') => preference(page, pattern).getByRole('combobox', { name: optionsMessages[locale]['action.providerAndModel'], exact: true })

async function openOptions(context: BrowserContext, extensionId: string): Promise<Page> {
    const page = await context.newPage()
    await page.goto(`chrome-extension://${extensionId}/options.html`)
    await expect(page.locator('.settings-navigation')).toBeVisible()
    return page
}
async function save(page: Page, locale: Locale = 'en'): Promise<void> {
    const button = page.getByRole('button', { name: optionsMessages[locale]['save.button'], exact: true })
    await button.click()
    await expect(button).toBeDisabled()
}
/** The second provider as if it had been configured earlier; everything after this uses the real settings page. */
async function addSecondProvider(context: BrowserContext, extensionId: string, baseUrl: string, overrides: SiteOverride[] = [], models: string[] = [SECOND.model, 'second-small']): Promise<void> {
    const page = await openOptions(context, extensionId)
    await page.evaluate(async ({ second, baseUrl, overrides, models }) => {
        const settings = (await chrome.storage.local.get('settings')).settings as Settings
        const [first] = settings.providers
        settings.providers.push({ ...first!, id: 'second', name: second.name, apiKey: second.key, baseUrl: `${baseUrl}/v1`, defaultModelId: models.at(-1)!, models: models.map(id => ({ ...first!.models[0]!, id })) })
        settings.sites.overrides = overrides
        await chrome.storage.local.set({ settings })
    }, { second: SECOND, baseUrl, overrides, models })
    await page.close()
}
const SITE = (pattern = '127.0.0.1', modelId = SECOND.model): SiteOverride => ({ pattern, model: { providerId: 'second', modelId } })
async function translateParagraph(page: Page): Promise<void> {
    await page.bringToFront()
    await page.mouse.click(5, 5)
    await expect.poll(() => page.evaluate(() => document.getSelection()?.isCollapsed ?? true)).toBe(true)
    await selectElementText(page, '#para')
    await expect(trigger(page)).toBeVisible()
    await trigger(page).click()
}

test('the settings page sends one site to its own provider; deleting that provider stops the site instead of redirecting it', async ({ configureProvider, context, extensionId, openFixturePage, server, second }) => {
    await configureProvider({ apiKey: 'sk-first', model: 'first-model', language: 'en' })
    await addSecondProvider(context, extensionId, second.baseUrl)
    const options = await openOptions(context, extensionId)
    await chooseSettingsDestination(options, 'sites')
    await options.getByRole('textbox', { name: 'Site for preferences', exact: true }).fill('127.0.0.1')
    await options.getByRole('button', { name: 'Add site preference', exact: true }).click()
    expect(await pageSelectOptions(modelSelect(options, '127.0.0.1'))).toEqual(['Inherit', 'E2E provider / first-model', `Second provider / ${SECOND.model}`, 'Second provider / second-small'])
    await choosePageSelect(modelSelect(options, '127.0.0.1'), { label: `Second provider / ${SECOND.model}` })
    await save(options)
    expect((await stored(options)).sites.overrides).toEqual([SITE()])

    const page = await openFixturePage()
    await translateParagraph(page)
    await expect(card(page)).toHaveAttribute('data-status', 'completed')
    await expect(siteNote(page)).toHaveText(`Site model: Second provider · ${SECOND.model}`)
    expect(second.requests.map(request => [request.apiKey, modelOf(request)])).toEqual([[SECOND.key, SECOND.model]])
    expect(server.requests).toHaveLength(0)

    // The same document under another host is another site: global default, and no model line.
    const other = await context.newPage()
    await other.goto(server.pageUrl('basic').replace('127.0.0.1', 'localhost'))
    await waitForKernelReady(other, extensionId)
    await translateParagraph(other)
    await expect(card(other)).toHaveAttribute('data-status', 'completed')
    await expect(siteNote(other)).toHaveCount(0)
    expect(server.requests.map(request => [request.apiKey, modelOf(request)])).toEqual([['sk-first', 'first-model']])
    expect(second.requests).toHaveLength(1)

    await options.bringToFront()
    await chooseSettingsDestination(options, 'providers')
    await choosePageSelect(options.getByRole('combobox', { name: 'Provider', exact: true }), 'second')
    await options.getByRole('button', { name: 'Delete provider', exact: true }).click()
    await save(options)
    expect((await stored(options)).sites.overrides).toEqual([SITE()])

    await page.bringToFront()
    await card(page).getByRole('button', { name: 'Translate again', exact: true }).click()
    await expect(card(page).getByRole('alert')).toContainText('The provider or model chosen for this site no longer exists.')
    await expect(siteNote(page)).toHaveCount(0)
    await expect(card(page).getByRole('button', { name: 'Open settings', exact: true })).toBeVisible()
    // A second attempt settles the first one, so an unwanted request would have arrived by now.
    await card(page).getByRole('button', { name: 'Retry', exact: true }).click()
    await expect(card(page).getByRole('alert')).toBeVisible()
    expect([server.requests.length, second.requests.length]).toEqual([1, 1])

    await options.bringToFront()
    await chooseSettingsDestination(options, 'sites')
    await expect(modelSelect(options, '127.0.0.1')).toHaveText(`No longer available: ${SECOND.model}`)
    await expect(preference(options, '127.0.0.1').getByRole('status')).toHaveText('Translation is stopped on this site. Choose another model or Inherit.')
    await choosePageSelect(modelSelect(options, '127.0.0.1'), { label: 'Inherit' })
    await save(options)
    await page.bringToFront()
    await card(page).getByRole('button', { name: 'Retry', exact: true }).click()
    await expect(card(page)).toHaveAttribute('data-status', 'completed')
    await expect(siteNote(page)).toHaveCount(0)
    expect(server.requests.map(modelOf)).toEqual(['first-model', 'first-model'])
    expect(second.requests).toHaveLength(1)
})

test('an iframe inherits the page model unless its own site names one', async ({ configureProvider, context, extensionId, framePage, server, second }) => {
    await configureProvider({ apiKey: 'sk-first', model: 'first-model', language: 'en' })
    await addSecondProvider(context, extensionId, second.baseUrl, [SITE()])
    const page = await framePage.open()
    // The model line appears before the request leaves, so count requests only after the card has completed.
    const translate = async (host: Page, frame: Frame): Promise<void> => {
        await waitForFrameKernelReady(host, frame, extensionId)
        await selectFrameText(host, frame)
        await openFrameCard(frame)
        await expect(frameCard(frame)).toHaveAttribute('data-status', 'completed')
    }
    const cross = framePage.frame(page, 'cross')
    await translate(page, cross)
    await expect(frameCard(cross).locator('.ai-card__site-model')).toHaveText(`Site model: Second provider · ${SECOND.model}`)
    expect([server.requests.length, second.requests.map(modelOf)]).toEqual([0, [SECOND.model]])
    await page.close()

    await addSitePreference(context, extensionId, SITE('localhost', 'second-small'))
    const next = await framePage.open()
    const nested = framePage.frame(next, 'cross')
    await translate(next, nested)
    await expect(frameCard(nested).locator('.ai-card__site-model')).toHaveText('Site model: Second provider · second-small')
    expect([server.requests.length, second.requests.map(modelOf)]).toEqual([0, [SECOND.model, 'second-small']])
})

async function addSitePreference(context: BrowserContext, extensionId: string, override: SiteOverride): Promise<void> {
    const page = await openOptions(context, extensionId)
    await chooseSettingsDestination(page, 'sites')
    await page.getByRole('textbox', { name: 'Site for preferences', exact: true }).fill(override.pattern)
    await page.getByRole('button', { name: 'Add site preference', exact: true }).click()
    await choosePageSelect(modelSelect(page, override.pattern), JSON.stringify([override.model!.providerId, override.model!.modelId]))
    await save(page)
    await page.close()
}

const RECOGNITION = { timeout: 30_000 }
async function captureWords(worker: Worker, page: Page, extensionId: string): Promise<Frame> {
    await page.bringToFront()
    await page.evaluate(() => {
        document.body.style.cssText = 'margin:0;background:white'
        document.body.innerHTML = '<p id="words" style="position:absolute;left:60px;top:120px;margin:0;color:black;font:64px Arial">HELLO WORLD</p>'
        return new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())))
    })
    const words = (await page.locator('#words').boundingBox())!
    await worker.evaluate(async (url) => {
        const tab = (await chrome.tabs.query({})).find(candidate => candidate.url === url)
        await (globalThis as unknown as { __limidE2E: E2EHooks }).__limidE2E.command('capture-region', tab)
    }, page.url())
    const isOverlay = (frame: Frame): boolean => frame.url().startsWith(`chrome-extension://${extensionId}/region-capture.html#`)
    await expect.poll(() => page.frames().some(isOverlay)).toBe(true)
    const frame = page.frames().find(isOverlay)!
    await expect(frame.locator('canvas.region-capture')).toBeVisible()
    await page.mouse.move(words.x - 16, words.y - 16)
    await page.mouse.down()
    await page.mouse.move(words.x + words.width + 16, words.y + words.height + 16, { steps: 4 })
    await page.mouse.up()
    return frame
}

test('area recognition follows the page it covers, and hands a deleted model to the side panel without sending', async ({ configureProvider, context, extensionId, serviceWorker, openFixturePage, server, second }, info) => {
    await configureProvider({ apiKey: 'sk-first', model: 'first-model', language: 'en' })
    await addSecondProvider(context, extensionId, second.baseUrl, [SITE()])
    const native = await nativeSidePanel(context, extensionId)
    const windowId = await serviceWorker.evaluate(async () => (await chrome.windows.getCurrent()).id!)
    try {
        const page = await openFixturePage()
        const frame = await captureWords(serviceWorker, page, extensionId)
        const result = frame.getByRole('region', { name: 'Recognition result' })
        await expect(result.locator('.ai-card__site-model')).toHaveText(`Site model: Second provider · ${SECOND.model}`, RECOGNITION)
        await expect.poll(() => second.requests.filter(request => request.completed).length).toBe(1)
        expect([server.requests.length, modelOf(second.requests[0])]).toEqual([0, SECOND.model])
        await page.screenshot({ path: info.outputPath('area-card-site-model.png') })
        await result.getByRole('button', { name: 'Close', exact: true }).click()
        await expect(page.locator('limid-region')).toHaveCount(0)

        const options = await openOptions(context, extensionId)
        await options.evaluate(async () => {
            const settings = (await chrome.storage.local.get('settings')).settings as Settings
            settings.providers = settings.providers.filter(provider => provider.id !== 'second')
            await chrome.storage.local.set({ settings })
        })
        await options.close()
        const next = await captureWords(serviceWorker, page, extensionId)
        const refused = next.getByRole('region', { name: 'Recognition result' })
        await expect(refused.getByRole('alert')).toContainText('The provider or model chosen for this site no longer exists.', RECOGNITION)
        await expect(refused.getByRole('group', { name: 'Recognized text' })).toHaveText(/HELLO WORLD/i)
        await page.screenshot({ path: info.outputPath('area-card-model-gone.png') })
        await refused.getByRole('button', { name: 'Open in side panel', exact: true }).click()
        await expect.poll(async () => (await native.contexts()).length).toBe(1)
        const panel = await native.panel(windowId)
        await expect.poll(() => panel.evaluate<string>('document.querySelector("#workbench-input").value')).toMatch(/HELLO WORLD/i)
        await expect.poll(() => panel.evaluate<string>('document.body.innerText')).toContain('The provider or model chosen for this task no longer exists.')
        await panel.screenshot(info.outputPath('panel-model-replaced.png'))
        expect([server.requests.length, second.requests.length]).toEqual([0, 1])
    } finally { await native.dispose() }
})

test('the context menu hands the site model to the side panel, which sends only on request', async ({ configureProvider, context, extensionId, serviceWorker, openFixturePage, server, second }) => {
    await configureProvider({ apiKey: 'sk-first', model: 'first-model', language: 'en' })
    await addSecondProvider(context, extensionId, second.baseUrl, [SITE()])
    const page = await openFixturePage('multiline')
    const panel = await context.newPage()
    await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`)
    await expect(panel.getByRole('textbox', { name: 'Original' })).toBeVisible()
    const windowId = await panel.evaluate(async () => (await chrome.windows.getCurrent()).id!)
    await serviceWorker.evaluate(async ({ url, windowId }) => {
        const tab = (await chrome.tabs.query({})).find(candidate => candidate.url === url)!
        await (globalThis as unknown as { __limidE2E: E2EHooks }).__limidE2E.contextMenuClick(
            { menuItemId: 'limid.translate-selection', selectionText: 'Another paragraph.', frameId: 0, pageUrl: url }, { id: tab.id, windowId })
    }, { url: page.url(), windowId })
    await expect(panel.getByRole('textbox', { name: 'Original' })).toHaveValue('Another paragraph.')
    expect([server.requests.length, second.requests.length]).toEqual([0, 0])
    await panel.getByRole('button', { name: 'Translate', exact: true }).click()
    await expect.poll(() => second.requests.filter(request => request.completed).length).toBe(1)
    expect([server.requests.length, modelOf(second.requests[0])]).toEqual([0, SECOND.model])
})

for (const scenario of [
    { locale: 'en', theme: 'light', layout: 'standard' }, { locale: 'zh-CN', theme: 'dark', layout: 'standard' },
    { locale: 'zh-CN', theme: 'light', layout: 'compact' }, { locale: 'en', theme: 'dark', layout: 'compact' },
] as const satisfies { locale: Locale; theme: Theme; layout: string }[]) test(`a long model name stays on one line: ${scenario.locale} ${scenario.theme} ${scenario.layout}`, async ({ configureProvider, context, extensionId, openFixturePage, second }, info) => {
    await configureProvider({ apiKey: 'sk-first', model: 'first-model', language: scenario.locale, theme: scenario.theme, quickCard: { layout: scenario.layout } })
    await addSecondProvider(context, extensionId, second.baseUrl, [SITE('127.0.0.1', LONG_MODEL), { pattern: 'docs.example.com', model: { providerId: 'gone', modelId: 'removed-model' } }], [LONG_MODEL, SECOND.model])
    const page = await openFixturePage()
    await translateParagraph(page)
    await expect(card(page)).toHaveAttribute('data-status', 'completed')
    const note = siteNote(page)
    await expect(note).toHaveAttribute('title', new RegExp(LONG_MODEL))
    expect(await note.evaluate((element) => {
        const { height } = element.getBoundingClientRect(), box = element.closest('.ai-card')!
        return { lines: Math.round(height / parseFloat(getComputedStyle(element).lineHeight)), overflow: box.scrollWidth > box.clientWidth }
    })).toEqual({ lines: 1, overflow: false })
    await page.screenshot({ path: info.outputPath(`card-${scenario.locale}-${scenario.theme}-${scenario.layout}.png`) })

    // The selection bar belongs to the translation, so it opens between the text and the model line.
    const reading = card(page).locator('.ai-card__reading'), bar = card(page).locator('.selection-bar:visible'), tools = card(page).locator('.ai-card__tools')
    const select = async (): Promise<void> => {
        const text = (await card(page).locator('.ai-card__text').boundingBox())!
        await page.mouse.move(text.x + 1, text.y + text.height / 2)
        await page.mouse.down()
        await page.mouse.move(text.x + 60, text.y + text.height / 2, { steps: 6 })
        await page.mouse.up()
        await expect(bar).toHaveCount(1)
    }
    // Every part has its own row in this order, and only the text may need scrolling.
    const expectStacked = async (...parts: Locator[]): Promise<void> => {
        await expect.poll(async () => {
            const boxes = await Promise.all(parts.map(part => part.boundingBox()))
            return boxes.every((box, index) => box && (index === 0 || box.y >= boxes[index - 1]!.y + boxes[index - 1]!.height - .5))
        }).toBe(true)
        await expect.poll(() => card(page).locator('.ai-card__body').evaluate(body => body.scrollHeight - body.clientHeight)).toBe(0)
        for (const part of parts) await expect(part).toBeInViewport({ ratio: .99 })
    }
    await select()
    await expectStacked(reading, bar, note, tools)
    await page.screenshot({ path: info.outputPath(`selected-${scenario.locale}-${scenario.theme}-${scenario.layout}.png`) })
    // Resizing closes the bar. The first step gives a card that is already short an explicit height; the rest reach the minimum.
    await card(page).locator('.ai-card__size').focus()
    await page.keyboard.press('ArrowDown')
    for (let step = 0; step < 6; step += 1) await page.keyboard.press('Shift+ArrowUp')
    // Without the original the text still fits at the minimum height, so only the standard card tightens.
    await expect(page.locator('limid-quick-ui')).toHaveAttribute('data-sized', '')
    await expect(page.locator('limid-quick-ui[data-short]')).toHaveCount(scenario.layout === 'standard' ? 1 : 0)
    await expect(bar).toHaveCount(0)
    await expectStacked(reading, note, tools)
    await page.screenshot({ path: info.outputPath(`short-${scenario.locale}-${scenario.theme}-${scenario.layout}.png`) })
    // Dragging from text that is still selected would move it instead of selecting.
    await page.evaluate(() => getSelection()?.removeAllRanges())
    await select()
    await expectStacked(reading, bar, note, tools)
    await page.screenshot({ path: info.outputPath(`short-selected-${scenario.locale}-${scenario.theme}-${scenario.layout}.png`) })

    const options = await openOptions(context, extensionId)
    for (const width of [1280, 360]) {
        await resizeViewport(options, { width, height: 900 })
        await chooseSettingsDestination(options, 'sites')
        await modelSelect(options, 'docs.example.com', scenario.locale).scrollIntoViewIfNeeded()
        expect(await options.locator('.settings-content-scroll').evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
        await options.screenshot({ path: info.outputPath(`settings-${scenario.locale}-${scenario.theme}-${width}.png`) })
    }
})
