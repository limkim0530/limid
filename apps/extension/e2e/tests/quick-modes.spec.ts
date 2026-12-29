import type { Settings } from '@limid/contracts'
import { AUTO_LOOKUP_DELAY } from '../../src/features/contextual-lookup/auto-lookup-controller'
import { card, chooseQuickAction, expect, selectElementText, test, trigger } from '../fixtures/extension'
import { activatePageContext, openPageContextGroup, pageContextCancel, pageContextPayload, pageContextStatus, pageContextText, pageContextView, sendPageContext } from '../fixtures/page-context-lookup'
import { assertAutomaticRequest, lookupPreferences } from '../fixtures/automatic-contextual-lookup'
import { lookupClock } from '../fixtures/lookup-clock'
import { chooseQuickSource } from '../fixtures/navigation'
import { quickLookupButton, quickOriginal, selectQuickOriginal } from '../fixtures/quick-contextual-lookup'

for (const variant of [
    { language: 'en', layout: 'standard', theme: 'light', fontSize: 'default', width: 920 },
    { language: 'zh-CN', layout: 'compact', theme: 'dark', fontSize: 'large', width: 320 },
] as const) {
    test(`the ${variant.layout} sentence menu previews, cancels and sends only on confirmation`, async ({ configureProvider, openFixturePage, server }) => {
        const { language, theme, layout, fontSize, width } = variant
        await configureProvider({ apiKey: 'sk-context', language, theme, fontSize, quickCard: { layout, startPinned: true } })
        const page = await openFixturePage('page-context'), quick = card(page)
        await page.setViewportSize({ width, height: 480 })
        const sentence = 'The bank is open.'
        await page.locator('#passage').evaluate((node, text) => {
            const span = document.createElement('span')
            span.id = 'sentence'
            span.textContent = text
            node.replaceChildren('Today. ', span, ' We can visit.')
        }, sentence)
        await selectElementText(page, '#sentence')
        await activatePageContext(page)
        const picker = quick.locator('.ai-card__picker'), menu = quick.locator('.ai-card__menu')
        if (layout === 'compact') {
            await expect(quickOriginal(page)).toHaveCount(0)
            await picker.click()
            await expect(menu).toBeVisible()
            await expect(pageContextView(page)).toHaveCount(0)
            await page.keyboard.press('Escape')
            await expect(picker).toBeFocused()
            await quick.locator('.ai-card__layout').click()
        }
        await expect(quickOriginal(page)).toHaveValue(sentence)
        await expect(quickOriginal(page)).not.toBeFocused()
        await expect(quickLookupButton(page)).toBeHidden()
        await picker.press('Space')
        await expect(picker).toHaveAttribute('aria-expanded', 'true')
        await expect(menu).toHaveAccessibleName(language === 'en' ? 'Action' : '动作')
        await expect(menu.locator('[aria-current=true]')).toHaveAttribute('data-value', 'translate')
        await expect(menu.locator('hr + button')).toHaveCount(1)
        await expect(pageContextView(page)).toHaveCount(1)
        await expect(pageContextView(page)).toBeEnabled()
        for (const button of await menu.getByRole('button').all()) {
            await page.keyboard.press('Tab')
            await expect(button).toBeFocused()
        }
        await expect(pageContextView(page)).toBeFocused()
        await page.keyboard.press('Enter')
        await expect(menu).toHaveCount(0)
        await expect(quick.locator('.ai-card__page-preview')).toBeFocused()
        await expect(quick.locator('.ai-card__speak-source')).toBeHidden()
        await expect(quick.locator('.ai-card__tools')).toBeHidden()
        await expect(quick.locator('.ai-card__size')).toBeVisible()
        const frame = (await quick.locator('.ai-card__body').boundingBox())!
        expect(frame.x + frame.width).toBeLessThanOrEqual((await quick.locator('.ai-card__size').boundingBox())!.x)
        await expect(pageContextText(page)).toHaveText('Today. ' + sentence + ' We can visit.')
        await expect(pageContextText(page).locator('mark')).toHaveText(sentence)
        await page.keyboard.press('Escape')
        await expect(picker).toBeFocused()
        await expect(picker).toHaveAttribute('aria-expanded', 'false')
        await picker.press('Enter')
        await quick.locator('.ai-card__pin').focus()
        await expect(menu).toHaveCount(0)
        await picker.click()
        await page.mouse.click(3, 3)
        await expect(menu).toHaveCount(0)
        await expect(quick.locator('.ai-card__pin')).toHaveAttribute('aria-pressed', 'true')
        await picker.click()
        await pageContextView(page).click()
        await expect(pageContextText(page)).toBeVisible()
        expect(server.requests).toHaveLength(1)
        await sendPageContext(page)
        expect(pageContextPayload(server)).toEqual({ contextBefore: 'Today. ', selectedWord: sentence, contextAfter: ' We can visit.', selectionStart: 7, selectionEnd: 7 + sentence.length })
        await quick.locator('.ai-card__navigation button').click()
        await expect(quickOriginal(page)).toHaveValue(sentence)
        await picker.click()
        await expect(menu).toBeVisible()
        await expect(pageContextView(page)).toBeEnabled()
        expect(server.requests).toHaveLength(2)
    })
}

test('the page context stays available for the same text after a lookup, Back and another action, until the page or the selection changes', async ({ configureProvider, openFixturePage, server }, info) => {
    await configureProvider({ apiKey: 'sk-context', quickCard: { startPinned: true } })
    const page = await openFixturePage('page-context'), quick = card(page), back = quick.getByRole('button', { name: 'Back', exact: true })
    const completed = async (requests: number): Promise<void> => {
        await expect.poll(() => server.requests.length).toBe(requests); await expect(quick).toHaveAttribute('data-status', 'completed')
    }
    await page.locator('#passage').evaluate(node => {
        const span = document.createElement('span'); span.id = 'sentence'; span.textContent = 'The bank is open.'
        node.replaceChildren('Today. ', span, ' We can visit.')
    })
    await selectElementText(page, '#sentence'); await activatePageContext(page); await completed(1)

    await selectQuickOriginal(page, 4, 8); await quickLookupButton(page).click(); await completed(2)
    await quick.locator('.ai-card__picker').click(); await expect(quick.locator('.ai-card__menu')).toBeVisible()
    await expect(pageContextView(page)).toHaveCount(0); await page.keyboard.press('Escape')
    await back.click(); await expect(quickOriginal(page)).toHaveValue('The bank is open.')
    await openPageContextGroup(page); await page.screenshot({ path: info.outputPath('after-back.png') })
    await pageContextView(page).click(); await expect(pageContextText(page)).toHaveText('Today. The bank is open. We can visit.')
    await pageContextCancel(page).click()

    await chooseQuickAction(quick, 'polish'); await completed(3)
    await openPageContextGroup(page); await pageContextView(page).click(); await sendPageContext(page); await completed(4)
    expect(pageContextPayload(server)).toEqual({ contextBefore: 'Today. ', selectedWord: 'The bank is open.', contextAfter: ' We can visit.', selectionStart: 7, selectionEnd: 24 })

    await back.click(); await page.locator('#sentence').evaluate(node => { node.firstChild!.nodeValue = 'The shop is open.' })
    await openPageContextGroup(page); await pageContextView(page).click()
    await expect(pageContextStatus(page)).toContainText('changed'); await expect(pageContextText(page)).toBeHidden()

    await selectElementText(page, 'h1'); await activatePageContext(page); await completed(5)
    await openPageContextGroup(page); await page.keyboard.press('Escape')
    await back.click(); await expect(quickOriginal(page)).toHaveValue('The bank is open.')
    await quick.locator('.ai-card__picker').click(); await expect(quick.locator('.ai-card__menu')).toBeVisible()
    await expect(pageContextView(page)).toHaveCount(0); expect(server.requests).toHaveLength(5)
})

test('Escape and cancel clear only the selected term, Enter on the original looks it up', async ({ configureProvider, openFixturePage, server }) => {
    await configureProvider({ apiKey: 'sk-context' })
    const page = await openFixturePage('quick-contextual')
    await chooseQuickSource(page, '#source')
    await expect(card(page)).toHaveAttribute('data-status', 'completed')
    for (const action of ['escape', 'cancel', 'submit']) {
        await selectQuickOriginal(page, 4, 8)
        await expect(quickLookupButton(page)).toHaveAccessibleName('Look up')
        await expect(card(page).locator('.ai-card__lookup-actions .selection-preview')).toHaveText('bank')
        if (action === 'submit') {
            await page.keyboard.press('Enter')
            break
        }
        if (action === 'escape') await page.keyboard.press('Escape')
        else await card(page).locator('.ai-card__lookup-actions .ai-btn--icon').click()
        await expect(quickLookupButton(page)).toBeHidden()
        await expect(quickOriginal(page)).toBeFocused()
        expect(server.requests).toHaveLength(1)
    }
    await expect(card(page).locator('.ai-card__lookup-identity')).toContainText('bank')
    await expect(card(page)).toHaveAttribute('data-status', 'completed')
    expect(server.requests).toHaveLength(2)
    assertAutomaticRequest(server)
})

test('collapsing at 499 ms cancels a pending lookup across re-expansion', async ({ configureProvider, openFixturePage, server, context, extensionId }) => {
    await configureProvider({ apiKey: 'sk-context', quickCard: { layout: 'compact' } })
    await lookupPreferences(context).check()
    const page = await openFixturePage('quick-contextual'), toggle = card(page).locator('.ai-card__layout')
    await chooseQuickSource(page, '#source')
    await expect(card(page)).toHaveAttribute('data-status', 'completed')
    await toggle.click()
    const clock = await lookupClock({ surface: 'quick', page }, extensionId)
    try {
        await selectQuickOriginal(page, 4, 8)
        await expect(card(page).locator('.ai-card__lookup-automatic [role=status]')).toBeVisible()
        await clock.runFor(AUTO_LOOKUP_DELAY - 1)
        await toggle.click()
        await expect(quickOriginal(page)).toHaveCount(0)
        await clock.runFor(1)
        await toggle.click()
        await expect(quickOriginal(page)).toBeVisible()
        await expect(quickLookupButton(page)).toBeHidden()
        await clock.runFor(AUTO_LOOKUP_DELAY)
        expect(server.requests).toHaveLength(1)
    } finally { await clock.dispose() }
})

test('compact dictionary badge and a long action with two history buttons fit fractional 320px at 125%', async ({ configureProvider, openFixturePage, serviceWorker, server }, info) => {
    await configureProvider({ apiKey: 'sk-inline', language: 'zh-CN', theme: 'dark', fontSize: 'large', quickCard: { layout: 'compact' } })
    const name = 'A long custom action for the selected passage'
    await serviceWorker.evaluate(async name => {
        const settings = (await chrome.storage.local.get('settings')).settings as Settings
        settings.actions.push({ id: 'long-custom', kind: 'custom', name, userTemplate: 'Rewrite {{text}}', outputRenderingFormat: 'text', overrides: [] })
        await chrome.storage.local.set({ settings: { ...settings, revision: settings.revision + 1 } })
    }, name)
    const page = await openFixturePage('word'), quick = card(page)
    await page.setViewportSize({ width: 320, height: 380 })
    await selectElementText(page, '#word')
    await trigger(page).click()
    await expect(quick).toHaveAttribute('data-status', 'completed')
    await quick.evaluate(node => { (node as HTMLElement).style.width = 'calc(100% - .5px)' })
    const badge = quick.locator('.ai-card__tag')
    await expect(badge).toHaveText('词典')
    expect(await badge.evaluate(node => {
        const range = document.createRange()
        range.selectNodeContents(node)
        return range.getClientRects().length
    })).toBe(1)
    await quick.screenshot({ path: info.outputPath('compact-zh-125.png') })
    await chooseQuickAction(quick, 'long-custom')
    const picker = quick.locator('.ai-card__picker')
    await expect(picker).toHaveText(name)
    await expect(quick).toHaveAttribute('data-status', 'completed')
    await chooseQuickAction(quick, 'polish')
    await expect(picker).toHaveAttribute('data-value', 'polish')
    await expect(quick).toHaveAttribute('data-status', 'completed')
    await quick.locator('nav button').click()
    await expect(picker).toHaveAccessibleName('动作 · ' + name)
    await expect(quick.locator('nav')).toBeFocused()
    await expect(quick.locator('nav button')).toHaveCount(2)
    await expect(quick.locator('textarea')).toHaveCount(0)
    await page.emulateMedia({ forcedColors: 'active' })
    const header = quick.locator('.ai-card__header')
    expect(await header.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(0)
    for (const button of await header.getByRole('button').all()) await expect(button).toBeInViewport({ ratio: 1 })
    await picker.press('Enter')
    const menu = quick.locator('.ai-card__menu')
    await expect(menu).toBeInViewport({ ratio: 1 })
    for (let remaining = await menu.locator('button').count(); remaining > 0; remaining--) await page.keyboard.press('Tab')
    await expect(menu.locator('[aria-current=true]')).toBeFocused()
    await expect(menu.locator('[aria-current=true]')).toBeInViewport({ ratio: 1 })
    expect(await menu.evaluate(node => node.scrollTop)).toBeGreaterThan(0)
    await page.screenshot({ path: info.outputPath('history-menu-forced-colors.png') })
    await page.keyboard.press('Escape')
    await expect(picker).toBeFocused()
    expect(server.requests).toHaveLength(3)
})
