import type { BrowserContext, Page } from '@playwright/test'
import type { Settings } from '@limid/contracts'
import { card, expect, selectElementText, test, trigger } from '../fixtures/extension'
import { CHANGELOG_SOURCE } from '../fixtures/changelog-output'
import { chooseSettingsDestination } from '../fixtures/options-navigation'
import { installSettingsReplies, holdSettingsReply, releaseSettingsReply, settingsReplySnapshot, waitSettingsReply } from '../fixtures/settings-replies'
import { timerClockSource } from '../fixtures/timer-clock'

async function closeOptions(context: BrowserContext, id: string) {
    for (const page of context.pages().filter(page => page.url() === `chrome-extension://${id}/options.html`)) await page.close()
}
async function panel(context: BrowserContext, id: string) {
    const page = await context.newPage()
    await page.addInitScript(timerClockSource([10_000]))
    await installSettingsReplies(page)
    await page.goto(`chrome-extension://${id}/sidepanel.html`)
    await page.getByRole('button', { name: 'Vocabulary', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Vocabulary settings', exact: true })).toBeEnabled()
    return page
}

/** Holds every real initial Settings reply before the cold Options App can publish readiness. */
async function holdColdOptionsRead(context: BrowserContext) {
    await context.addInitScript(() => {
        if (location.pathname !== '/options.html') return
        const send = chrome.runtime.sendMessage.bind(chrome.runtime), held: (() => void)[] = []
        let released = false, reads = 0
        Object.assign(window, { coldRead: { waiting: () => held.length, reads: () => reads, release: () => { released = true; for (const release of held.splice(0)) release() } } })
        chrome.runtime.sendMessage = async (message: unknown) => {
            const result: unknown = await send(message)
            if (message && typeof message === 'object' && 'type' in message && message.type === 'management.settings.get') {
                reads++
                if (!released) await new Promise<void>(resolve => held.push(resolve))
            }
            return result
        }
    })
}
const vocabularyHeading = (page: Page) => page.locator('[data-settings-heading="vocabulary"]')
const advance = (page: Page, ms: number) => page.evaluate(`globalThis.__testTimerClock.runFor(${ms})`)
const releaseColdRead = (page: Page) => page.evaluate(() => (window as unknown as { coldRead: { release(): void } }).coldRead.release())

test('cold Vocabulary settings waits for a real read and subscription, then focuses its subsection once', async ({ context, extensionId, server }) => {
    await closeOptions(context, extensionId)
    await holdColdOptionsRead(context)
    const source = await panel(context, extensionId), entry = source.getByRole('button', { name: 'Vocabulary settings', exact: true })
    const created = context.waitForEvent('page')
    await entry.click()
    const options = await created
    await options.waitForURL(`chrome-extension://${extensionId}/options.html`)
    await options.waitForFunction(() => (window as unknown as { coldRead: { waiting(): number } }).coldRead.waiting() > 0)
    await expect(entry).toBeDisabled()
    expect((await settingsReplySnapshot(source)).counts['options.open']).toBe(1)
    expect((await settingsReplySnapshot(source)).counts['options.destination.show'] ?? 0).toBe(0)
    await advance(source, 9_999)
    expect((await settingsReplySnapshot(source)).counts['options.destination.show'] ?? 0).toBe(0)
    await releaseColdRead(options)
    await expect(options.locator('[data-settings-panel="learning"]')).toBeVisible()
    await expect(vocabularyHeading(options)).toBeFocused()
    await expect(vocabularyHeading(options)).toBeInViewport()
    await expect(entry).toBeEnabled()
    await advance(source, 2)
    expect((await settingsReplySnapshot(source)).counts['options.destination.show']).toBe(1)
    expect(context.pages().filter(page => page.url() === options.url())).toHaveLength(1)
    expect(server.requests).toHaveLength(0)
})

test('reusing Vocabulary settings preserves its unsaved draft and a single title divider', async ({ context, extensionId, configureProvider, server }) => {
    await configureProvider({ apiKey: 'sk-ok', language: 'en', theme: 'light' })
    await closeOptions(context, extensionId)
    const options = await context.newPage()
    await options.goto(`chrome-extension://${extensionId}/options.html`)
    await chooseSettingsDestination(options, 'appearance')
    await options.getByRole('radio', { name: 'Dark', exact: true }).check()
    const source = await panel(context, extensionId)
    await source.getByRole('button', { name: 'Vocabulary settings', exact: true }).click()
    await expect(vocabularyHeading(options)).toBeFocused()
    await expect(vocabularyHeading(options)).toBeInViewport()
    await expect(options.locator('.save-state')).toHaveAttribute('data-state', 'unsaved')
    const dividers = await options.locator('[data-settings-panel="learning"] .settings-block').evaluateAll(sections => sections.map(section => {
        const heading = section.querySelector('h3')!, card = section.querySelector('.ui-card')!, rows = [...section.querySelectorAll('.setting-row')]
        return { heading: getComputedStyle(heading).borderBottomWidth, card: getComputedStyle(card).borderTopWidth,
            first: getComputedStyle(rows[0]!).borderTopWidth, rest: rows.slice(1).map(row => getComputedStyle(row).borderTopWidth) }
    }))
    expect(dividers).toHaveLength(1)
    for (const value of dividers) { expect(value.heading).toBe('0px'); expect(value.card).toBe('1px'); expect(value.first).toBe('0px'); expect(value.rest.every(border => border === '1px')).toBe(true) }
    const historyRow = options.locator('#settings-history-enabled').locator('xpath=ancestor::div[contains(@class, "setting-row")][1]')
    await expect(historyRow).toHaveCSS('border-top-width', '0px')
    await expect(historyRow.locator('xpath=ancestor::div[contains(@class, "ui-card")][1]')).toHaveCSS('border-top-width', '1px')
    await chooseSettingsDestination(options, 'appearance')
    await expect(options.getByRole('radio', { name: 'Dark', exact: true })).toBeChecked()
    expect((await settingsReplySnapshot(source)).counts['options.open']).toBe(1)
    expect((await settingsReplySnapshot(source)).counts['options.destination.show']).toBe(1)
    expect(server.requests).toHaveLength(0)
})

test('busy Vocabulary settings rejects navigation and requires an explicit retry after Save', async ({ context, extensionId, configureProvider, server }) => {
    await configureProvider({ apiKey: 'sk-ok', language: 'en' })
    await closeOptions(context, extensionId)
    const options = await context.newPage()
    await installSettingsReplies(options)
    await options.goto(`chrome-extension://${extensionId}/options.html`)
    await chooseSettingsDestination(options, 'appearance')
    await options.getByRole('radio', { name: 'Dark', exact: true }).check()
    const saved = await holdSettingsReply(options, 'management.settings.save')
    await options.getByRole('button', { name: 'Save changes', exact: true }).click()
    await waitSettingsReply(options, saved)
    const source = await panel(context, extensionId), entry = source.getByRole('button', { name: 'Vocabulary settings', exact: true })
    await entry.click()
    await expect(source.getByRole('status').filter({ hasText: 'Settings is busy. Try again when the current operation finishes.' })).toBeVisible()
    await expect(vocabularyHeading(options)).toHaveCount(0)
    await releaseSettingsReply(options, saved)
    await expect(options.locator('.save-state')).toHaveAttribute('data-state', 'saved')
    await expect(vocabularyHeading(options)).toHaveCount(0)
    await source.bringToFront(); await entry.click()
    await expect(vocabularyHeading(options)).toBeFocused()
    expect((await settingsReplySnapshot(source)).counts['options.open']).toBe(2)
    expect((await settingsReplySnapshot(source)).counts['options.destination.show']).toBe(2)
    expect(server.requests).toHaveLength(0)
})

test('a retired cold Vocabulary intent cannot navigate after the read finally completes', async ({ context, extensionId, server }) => {
    await closeOptions(context, extensionId); await holdColdOptionsRead(context)
    const source = await panel(context, extensionId), created = context.waitForEvent('page')
    await source.getByRole('button', { name: 'Vocabulary settings', exact: true }).click()
    const options = await created
    await options.waitForURL(`chrome-extension://${extensionId}/options.html`)
    await options.waitForFunction(() => (window as unknown as { coldRead: { waiting(): number } }).coldRead.waiting() > 0)
    await source.bringToFront()
    await source.getByRole('button', { name: 'Translate workspace' }).click()
    await releaseColdRead(options)
    await expect(options.locator('[data-settings-panel="providers"]')).toBeVisible()
    await advance(source, 10_001)
    expect((await settingsReplySnapshot(source)).counts['options.destination.show'] ?? 0).toBe(0)
    await expect(vocabularyHeading(options)).toHaveCount(0)
    await expect(source.locator('#workbench-input')).toBeVisible()
    expect(server.requests).toHaveLength(0)
})

for (const variant of [
    { language: 'en', fontSize: 'default', theme: 'light', layout: 'standard', markdown: true },
    { language: 'en', fontSize: 'default', theme: 'light', layout: 'compact', markdown: false },
    { language: 'zh-CN', fontSize: 'large', theme: 'dark', layout: 'standard', markdown: false },
    { language: 'zh-CN', fontSize: 'large', theme: 'dark', layout: 'compact', markdown: true },
] as const) test(`ordinary results use 14px with scaling: ${variant.language} ${variant.layout} ${variant.markdown ? 'Markdown' : 'plain'}`, async ({ configureProvider, context, extensionId, openFixturePage, serviceWorker, server }) => {
    await configureProvider({ apiKey: 'sk-changelog', language: variant.language, theme: variant.theme, fontSize: variant.fontSize, quickCard: { layout: variant.layout } })
    await serviceWorker.evaluate(async markdown => {
        const settings = (await chrome.storage.local.get('settings')).settings as Settings
        settings.rendering.markdown = markdown; settings.revision++
        await chrome.storage.local.set({ settings })
    }, variant.markdown)
    const expected = variant.fontSize === 'large' ? '17.5px' : '14px'
    const page = await openFixturePage(), held = server.holdNextStream()
    await page.locator('#para').evaluate(node => { node.textContent = 'A paragraph about reading with AI.' })
    await selectElementText(page, '#para'); await trigger(page).click()
    await expect(card(page)).toHaveAttribute('data-status', 'streaming')
    await expect(card(page)).toHaveAttribute('data-layout', variant.layout)
    await expect(card(page).locator('.ai-card__result')).toHaveCSS('font-size', expected)
    held()
    await expect(card(page)).toHaveAttribute('data-status', 'completed')
    await expect(card(page).locator('.ai-card__result')).toHaveCSS('font-size', expected)
    await expect(card(page).locator(variant.markdown ? '.ai-markdown > p' : '.plain').first()).toHaveCSS('font-size', expected)
    const panelPage = await context.newPage()
    await panelPage.goto(`chrome-extension://${extensionId}/sidepanel.html`)
    const panelHold = server.holdNextStream()
    await panelPage.locator('#workbench-input').fill(CHANGELOG_SOURCE + '\nSide panel passage.'); await panelPage.locator('.run-bar > button.primary').click()
    await expect(panelPage.locator('main')).toHaveAttribute('data-status', 'streaming')
    await expect(panelPage.locator('.translation-result')).toHaveCSS('font-size', expected)
    panelHold()
    await expect(panelPage.locator('main')).toHaveAttribute('data-status', 'completed')
    await expect(panelPage.locator('.translation-result')).toHaveCSS('font-size', expected)
    await expect(panelPage.locator(variant.markdown ? '.translation-result .ai-markdown > p' : '.translation-result .plain').first()).toHaveCSS('font-size', expected)
    expect(server.requests).toHaveLength(2)
})
