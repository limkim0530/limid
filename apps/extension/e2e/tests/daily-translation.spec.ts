import type { Settings } from '@limid/contracts'
import { chooseQuickAction, card, expect, keepPanelInTab, selectElementText, test, trigger } from '../fixtures/extension'
import { seedNative } from '../fixtures/backup-snapshot'
import { openWordPanel } from '../fixtures/word-hover'
import { openGeneralGroup } from '../fixtures/options-navigation'
import { chooseQuickSource } from '../fixtures/navigation'
import { commonMessages } from '../../src/i18n/messages/common'
import { quickMessages } from '../../src/i18n/messages/quick'

test.use({ viewport: { width: 920, height: 640 }, colorScheme: 'light' })

test('reuse, explicit refresh, configured page action and one-click handoff', async ({ context, extensionId, configureProvider, openFixturePage, server, serviceWorker }, info) => {
    await configureProvider({ apiKey: 'sk-session', language: 'en', theme: 'light' })
    await serviceWorker.evaluate(async () => {
        const settings = (await chrome.storage.local.get('settings')).settings as Settings
        settings.actions.push({ id: 'daily-custom', kind: 'custom', name: 'Rewrite as heading', userTemplate: 'Heading for {{text}}', outputRenderingFormat: 'text', overrides: [] })
        await chrome.storage.local.set({ settings: { ...settings, revision: settings.revision + 1 } })
    })
    const panel = await openWordPanel(context, extensionId)
    const source = panel.locator('#workbench-input')
    await source.fill('An existing draft')
    const page = await openFixturePage('basic')
    const openCard = async () => {
        await selectElementText(page, '#para')
        await trigger(page).click()
        await expect(card(page)).toHaveAttribute('data-status', 'completed')
    }
    await openCard()
    expect(server.requests).toHaveLength(1)
    await page.keyboard.press('Escape')
    await expect(card(page)).toHaveCount(0)
    await page.locator('h1').click()
    await openCard()
    expect(server.requests).toHaveLength(1)

    await card(page).getByRole('button', { name: 'Translate again', exact: true }).click()
    await expect.poll(() => server.requests.length).toBe(2)
    await expect(card(page)).toHaveAttribute('data-status', 'completed')
    const refreshed = await card(page).locator('.ai-card__result').innerText()
    await chooseQuickAction(card(page), 'daily-custom')
    await expect(card(page).locator('.ai-card__result')).toContainText('Heading for The quick brown fox')
    expect(server.requests).toHaveLength(3)
    await card(page).screenshot({ path: info.outputPath('quick-en-light-920x640.png') })

    await keepPanelInTab(context)
    await card(page).getByRole('button', { name: 'Open in side panel', exact: true }).click()
    await expect(panel.locator('.translation-result')).toContainText('Heading for The quick brown fox')
    await expect(panel.getByRole('button', { name: 'Compare', exact: true })).toHaveCount(0)
    await expect(panel.locator('main > .notice, .workspace-source > .notice')).toHaveCount(0)
    expect(server.requests).toHaveLength(3)
    await panel.getByRole('button', { name: 'Back', exact: true }).click()
    await expect(source).toHaveValue('An existing draft')

    await source.fill(await page.locator('#para').innerText())
    await panel.getByRole('button', { name: 'Translate', exact: true }).click()
    await expect(panel.locator('.translation-result')).toHaveText(refreshed)
    expect(server.requests).toHaveLength(3)
    await panel.getByRole('button', { name: 'Translate again', exact: true }).click()
    await expect.poll(() => server.requests.length).toBe(4)
    await expect(panel.locator('main')).toHaveAttribute('data-status', 'completed')
})

for (const variant of [
    { layout: 'standard', language: 'zh-CN', theme: 'light', width: 420, height: 540 },
    { layout: 'compact', language: 'en', theme: 'dark', width: 360, height: 420 },
] as const) {
    test(`long Quick ${variant.layout} output scrolls while the controls stay visible`, async ({ configureProvider, openFixturePage, server }, info) => {
        const { layout, language, theme, width, height } = variant
        await configureProvider({ apiKey: 'sk-session', language, theme, quickCard: { layout } })
        const page = await openFixturePage('card')
        await page.setViewportSize({ width: 920, height: 1200 })
        await chooseQuickSource(page, '#long')
        const quick = card(page)
        await expect(quick).toHaveAttribute('data-status', 'completed')
        await page.setViewportSize({ width, height })
        const reading = quick.getByRole('region', { name: quickMessages[language]['card.reading'], exact: true })
        const controls = [
            quick.getByRole('button', { name: commonMessages[language]['action.copy'], exact: true }),
            quick.getByRole('button', { name: commonMessages[language]['action.listen'], exact: true }),
            quick.locator('.ai-card__picker'),
        ]
        if (layout === 'standard') {
            const source = quick.locator('.ai-card__lookup textarea')
            controls.push(source)
            const distance = await source.evaluate(node => { node.scrollTop = node.scrollHeight; return node.scrollTop })
            expect(distance).toBeGreaterThan(0)
            expect(await source.evaluate(node => Math.abs(node.scrollHeight - node.clientHeight - node.scrollTop))).toBeLessThanOrEqual(1)
            expect(await reading.evaluate(node => node.scrollTop)).toBe(0)
            await source.evaluate(node => { node.scrollTop = 0 })
            controls.push(quick.getByRole('button', { name: quickMessages[language]['card.openInSidePanel'], exact: true }))
        }
        const before = await Promise.all(controls.map(async control => {
            await expect(control).toBeInViewport({ ratio: 1 })
            return control.boundingBox()
        }))
        const pageScroll = await page.evaluate(() => window.scrollY)
        const bounds = (await reading.boundingBox())!
        await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + 35)
        await page.mouse.wheel(0, 340)
        await expect.poll(() => reading.evaluate(node => node.scrollTop)).toBeGreaterThan(0)
        expect(await Promise.all(controls.map(control => control.boundingBox()))).toEqual(before)
        expect(await page.evaluate(() => window.scrollY)).toBe(pageScroll)
        expect(await quick.locator('.ai-card__body').evaluate(node => node.scrollTop)).toBe(0)
        await quick.screenshot({ path: info.outputPath(`quick-scroll-${language}-${theme}-${width}x${height}.png`) })
        await reading.focus()
        await page.keyboard.press('Home')
        await expect.poll(() => reading.evaluate(node => node.scrollTop)).toBe(0)
        expect(server.requests).toHaveLength(1)
    })
}

for (const language of ['zh-CN', 'en'] as const) {
    test(`long Quick translation scrolls below the original in ${language}`, async ({ configureProvider, openFixturePage, server }, info) => {
        const theme = language === 'zh-CN' ? 'light' : 'dark'
        await configureProvider({ apiKey: 'sk-markdown', language, theme, fontSize: language === 'en' ? 'large' : 'default', density: language === 'en' ? 'compact' : 'comfortable' })
        const page = await openFixturePage('card')
        await page.setViewportSize({ width: 420, height: 540 })
        await page.locator('h1').evaluate(node => { node.textContent = 'Good evening' })
        await chooseQuickSource(page, 'h1')
        const quick = card(page), messages = quickMessages[language]
        await expect(quick).toHaveAttribute('data-status', 'completed')
        const original = quick.locator('.ai-card__lookup textarea')
        await expect(original).toHaveValue('Good evening')
        const reading = quick.getByRole('region', { name: messages['card.reading'], exact: true })
        const controls = [
            original,
            quick.getByRole('button', { name: commonMessages[language]['action.copy'], exact: true }),
            quick.locator('.ai-card__picker'),
        ]
        const before = await Promise.all(controls.map(async control => {
            await expect(control).toBeInViewport({ ratio: 1 })
            return control.boundingBox()
        }))
        const bounds = (await reading.boundingBox())!
        expect(before[0]!.y + before[0]!.height).toBeLessThanOrEqual(bounds.y)
        const pageScroll = await page.evaluate(() => window.scrollY)
        const controlsScroll = await quick.locator('.ai-card__controls').evaluate(node => node.scrollTop)
        await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)
        await page.mouse.wheel(0, 340)
        await expect.poll(() => reading.evaluate(node => node.scrollTop)).toBeGreaterThan(0)
        expect(await Promise.all(controls.map(control => control.boundingBox()))).toEqual(before)
        expect(await quick.locator('.ai-card__controls').evaluate(node => node.scrollTop)).toBe(controlsScroll)
        expect(await page.evaluate(() => window.scrollY)).toBe(pageScroll)
        expect(server.requests).toHaveLength(1)
        await quick.screenshot({ path: info.outputPath(`quick-expanded-scroll-${language}-${theme}-420x540.png`) })
    })
}

test('long output and record lists scroll inside the side panel at a short viewport', async ({ context, extensionId, configureProvider, serviceWorker }, info) => {
    await configureProvider({ apiKey: 'sk-session', language: 'en', theme: 'light' })
    const panel = await openWordPanel(context, extensionId)
    await panel.setViewportSize({ width: 380, height: 360 })
    await panel.locator('#workbench-input').fill('Long translation line. '.repeat(100))
    await panel.getByRole('button', { name: 'Translate', exact: true }).click()
    await expect(panel.locator('main')).toHaveAttribute('data-status', 'completed')
    await seedNative(serviceWorker, { history: 32, vocabulary: 32 })

    const scroll = async (selector: string, fixedSelector: string) => {
        const fixed = panel.locator(fixedSelector)
        const position = await fixed.boundingBox()
        const amount = await panel.locator(selector).evaluate(node => { node.scrollTop = node.scrollHeight; return node.scrollTop })
        expect(amount).toBeGreaterThan(0)
        expect(await fixed.boundingBox()).toEqual(position)
        expect(await panel.evaluate(() => document.scrollingElement?.scrollTop)).toBe(0)
    }
    await scroll('.result-panel', '.language-direction')
    await expect(panel.locator('.language-direction')).toBeInViewport()
    const arrowGaps = await panel.locator('.language-direction').evaluate(row => {
        const [from, to] = [...row.querySelectorAll('button')].map(button => button.getBoundingClientRect())
        const arrow = row.querySelector(':scope > svg')!.getBoundingClientRect()
        return [arrow.left - from!.right, to!.left - arrow.right]
    })
    expect(Math.abs(arrowGaps[0]! - arrowGaps[1]!)).toBeLessThan(1)
    await panel.screenshot({ path: info.outputPath('panel-result-en-light-380x360.png') })

    for (const name of ['History', 'Vocabulary']) {
        await panel.getByRole('button', { name, exact: true }).click()
        await expect(panel.locator('.record-item').first()).toBeVisible()
        await scroll('.record-scroll', '.record-search')
        await panel.screenshot({ path: info.outputPath(`panel-${name.toLowerCase()}-en-light-380x360.png`) })
    }
})

test('original lookup preferences are in Translation and stay set after reload', async ({ context, configureProvider, serviceWorker }, info) => {
    await configureProvider({ apiKey: 'sk-ok', language: 'zh-CN', theme: 'dark' })
    const options = context.pages().find(page => page.url().endsWith('/options.html'))!
    await openGeneralGroup(options, 'translation')
    const automatic = options.getByRole('checkbox', { name: '选词后自动查词' })
    const readAloud = options.getByRole('checkbox', { name: '查词时朗读' })
    await expect(automatic).not.toBeChecked()
    await expect(readAloud).not.toBeChecked()
    await automatic.check()
    await readAloud.check()
    await options.getByRole('button', { name: '保存更改', exact: true }).click()
    await expect.poll(() => serviceWorker.evaluate(async () => ((await chrome.storage.local.get('settings')).settings as Settings).rendering))
        .toMatchObject({ lookupAutomatically: true, readLookupAloud: true })
    await expect(options.locator('.settings-alerts, [data-general-activity]')).toHaveCount(0)
    await options.reload()
    await openGeneralGroup(options, 'translation')
    await expect(automatic).toBeChecked()
    await expect(readAloud).toBeChecked()
    await options.screenshot({ path: info.outputPath('options-zh-dark-920x640.png') })
})

test('the side panel shows the provider wait in the result area until text arrives', async ({ context, extensionId, configureProvider, server }, info) => {
    await configureProvider({ apiKey: 'sk-ok', language: 'zh-CN', theme: 'light' })
    const panel = await openWordPanel(context, extensionId)
    await panel.setViewportSize({ width: 380, height: 460 })
    const result = panel.locator('.result-panel')
    const waiting = panel.getByText('正在等待提供方…', { exact: true })
    const release = server.holdNextStream('before-response')
    try {
        await expect(waiting).toHaveCount(0)
        await panel.locator('#workbench-input').fill('Show the wait inside the translation result.')
        await panel.getByRole('button', { name: '翻译', exact: true }).click()
        await expect.poll(() => server.requests.length).toBe(1)
        await expect(result.getByText('正在等待提供方…', { exact: true })).toBeVisible()
        await expect(waiting).toHaveCount(1)
        await panel.screenshot({ path: info.outputPath('panel-waiting-zh-light-380x460.png') })
        release()
        await expect(result.locator('.translation-result')).not.toBeEmpty()
        await expect(waiting).toHaveCount(0)
    } finally { release() }
})

for (const variant of [
    { layout: 'standard', language: 'zh-CN', theme: 'light' },
    { layout: 'compact', language: 'en', theme: 'dark' },
] as const) {
    test(`Quick ${variant.layout} shows the provider wait inside its result area`, async ({ configureProvider, openFixturePage, server }, info) => {
        const { layout, language, theme } = variant
        await configureProvider({ apiKey: 'sk-ok', language, theme, quickCard: { layout } })
        const page = await openFixturePage('card')
        const quick = card(page)
        const result = quick.locator('.ai-card__result')
        const waiting = result.getByText(commonMessages[language]['status.waitingForProvider'], { exact: true })
        const release = server.holdNextStream('before-response')
        try {
            await chooseQuickSource(page, '#para')
            await expect.poll(() => server.requests.length).toBe(1)
            await expect(waiting).toBeVisible()
            await expect(quick.getByRole('button', { name: commonMessages[language]['action.stop'], exact: true })).toBeVisible()
            await quick.screenshot({ path: info.outputPath(`quick-waiting-${language}-${theme}.png`) })
            release()
            await expect(result.locator('.ai-card__text')).not.toBeEmpty()
            await expect(waiting).toHaveCount(0)
        } finally { release() }
    })
}

test('streaming keeps Copy and Stop together once the provider sends text', async ({ context, extensionId, configureProvider, server }, info) => {
    await configureProvider({ apiKey: 'sk-ok', language: 'en', theme: 'light' })
    const panel = await openWordPanel(context, extensionId)
    await panel.setViewportSize({ width: 380, height: 460 })
    const toolbar = panel.locator('.result-toolbar')
    const stop = toolbar.getByRole('button', { name: 'Stop', exact: true })
    const copy = toolbar.getByRole('button', { name: 'Copy', exact: true })
    const release = server.holdNextStream()
    try {
        await panel.locator('#workbench-input').fill('Keep the first translation fragment.')
        await panel.getByRole('button', { name: 'Translate', exact: true }).click()
        await expect(stop).toBeVisible()
        await expect(copy).toBeEnabled()
        await expect(panel.getByText(/^(Translating|Waiting for your provider)/)).toHaveCount(0)
        const copyBox = await copy.boundingBox()
        const stopBox = await stop.boundingBox()
        expect(stopBox!.x).toBeGreaterThan(copyBox!.x)
        expect(stopBox!.y).toBe(copyBox!.y)
        await panel.screenshot({ path: info.outputPath('panel-stream-en-light-380x460.png') })
        await stop.click()
        await expect(panel.locator('main')).toHaveAttribute('data-status', 'cancelled')
        await expect.poll(() => server.requests[0]?.aborted).toBe(true)
        await expect(copy).toBeEnabled()
    } finally { release() }
})
