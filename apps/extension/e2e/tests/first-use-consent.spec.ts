import type { BrowserContext, Page } from '@playwright/test'
import { cutFocusRing, expectAccessible } from '../fixtures/accessibility'
import { installedOptions } from '../fixtures/consent'
import { card, expect, selectElementText, test, trigger } from '../fixtures/extension'
import { waitForFramePolicy } from '../fixtures/frame-context'
import { translateIdentity } from '../fixtures/history-identity'
import { openGeneralGroup } from '../fixtures/options-navigation'
import { host, type E2EHooks } from '../fixtures/region-capture'

/** Nothing leaves the browser before the user agreed, nor after a withdrawal. */
const notice = (page: Page) => page.getByRole('heading', { level: 1, name: /^(Before you start|开始使用前)$/ })
const agree = (page: Page) => page.getByRole('button', { name: /^(Agree and start|同意并开始使用)$/ })
const original = (page: Page) => page.getByRole('textbox', { name: 'Original' })
const agreement = (page: Page) => page.evaluate(async () => (await chrome.storage.local.get('consent')).consent)
const request = (text: string) => ({ actionId: 'translate', text, sourceLanguage: 'auto' as const, targetLanguage: 'zh-Hans' as const })

async function openPanel(context: BrowserContext, extensionId: string): Promise<Page> {
    const page = await context.newPage()
    await page.goto(`chrome-extension://${extensionId}/sidepanel.html`)
    return page
}
/** The paragraph is still selected from before: a press on it would drag the text instead of selecting it. */
async function translateAgain(page: Page): Promise<void> {
    await page.bringToFront()
    await page.evaluate(() => { getSelection()?.removeAllRanges() })
    await selectElementText(page, '#para')
    await trigger(page).click()
    await expect(card(page)).toHaveAttribute('data-status', 'completed')
}
async function withdraw(page: Page): Promise<void> {
    await openGeneralGroup(page, 'privacy')
    await page.getByRole('button', { name: /^(Withdraw|撤回同意)$/ }).click()
    await page.getByRole('button', { name: /^(Withdraw now|确认撤回)$/ }).click()
    await expect(notice(page)).toBeVisible()
}

test.describe('before the user agreed', () => {
    test.use({ consented: false })

    test('every entry leads to the notice and nothing is sent; agreeing starts an open page without a reload', async ({ configureProvider, context, extensionId, openFixturePage, server, serviceWorker }) => {
        const installed = await installedOptions(context)
        await expect(notice(installed)).toBeFocused()
        await configureProvider({ apiKey: 'sk-ok' })
        const page = await openFixturePage()
        await waitForFramePolicy(page, page.mainFrame(), extensionId, false)
        await selectElementText(page, '#para')
        await expect(trigger(page)).toHaveCount(0)

        for (const command of ['translate-selection', 'capture-region']) {
            await page.bringToFront()
            const [opened] = await Promise.all([
                context.waitForEvent('page'),
                // Without the Options page of the installation, the command has to open a new one.
                context.pages().find((candidate) => candidate.url().endsWith('/options.html'))!.close().then(() => serviceWorker.evaluate(async ({ command, url }) => {
                    const tab = (await chrome.tabs.query({})).find((candidate) => candidate.url === url)
                    await (globalThis as unknown as { __limidE2E: E2EHooks }).__limidE2E.command(command, tab)
                }, { command, url: page.url() })),
            ])
            await expect(opened).toHaveURL(/\/options\.html$/)
            await expect(notice(opened)).toBeVisible()
        }
        await expect(host(page)).toHaveCount(0)
        await expect(card(page)).toHaveCount(0)

        // The menu's text waits in the side panel until the user agreed there.
        const panel = await openPanel(context, extensionId)
        await expect(notice(panel)).toBeVisible()
        await serviceWorker.evaluate(async (windowId) => {
            await (globalThis as unknown as { __limidE2E: E2EHooks }).__limidE2E.contextMenuClick({ menuItemId: 'limid.translate-selection', selectionText: 'Chosen before agreeing' }, { windowId })
        }, await panel.evaluate(async () => (await chrome.windows.getCurrent()).id ?? -1))
        await expect(notice(panel)).toBeVisible()
        // A page of the extension that asks for a translation anyway is refused by the worker.
        expect(await translateIdentity(panel, request('Refused'))).toMatchObject({ type: 'translation.failed', payload: { error: { code: 'CONFIG_INVALID', reason: 'consent-required' } } })
        expect(server.requests).toHaveLength(0)
        expect(await agreement(panel)).toBeUndefined()

        await agree(panel).click()
        await expect(original(panel)).toHaveValue('Chosen before agreeing')
        expect(server.requests).toHaveLength(0)
        expect(await agreement(panel)).toEqual({ version: 1, acceptedAt: expect.any(Number) })
        const options = context.pages().find((candidate) => candidate.url().endsWith('/options.html'))!
        await expect(options.getByRole('button', { name: 'Add provider', exact: true })).toBeVisible()

        await waitForFramePolicy(page, page.mainFrame(), extensionId, true)
        await translateAgain(page)
        expect(server.requests).toHaveLength(1)
    })

    test('the keyboard reaches the agreement from the heading', async ({ context }) => {
        const page = await installedOptions(context)
        await expect(notice(page)).toBeFocused()
        await page.keyboard.press('Tab')
        await expect(agree(page)).toBeFocused()
        expect(await cutFocusRing(page)).toEqual([])
        await page.keyboard.press('Enter')
        await expect(page.getByRole('button', { name: 'Add provider', exact: true })).toBeVisible()
    })
})

test('withdrawing ends what is running, closes the card and keeps the settings', async ({ configureProvider, context, extensionId, openFixturePage, server }) => {
    await configureProvider({ apiKey: 'sk-ok' })
    const options = await context.newPage(), caller = await openPanel(context, extensionId)
    await options.goto(`chrome-extension://${extensionId}/options.html`)
    await expect(original(caller)).toBeVisible()
    const page = await openFixturePage()
    server.holdNextStream()
    await selectElementText(page, '#para')
    await trigger(page).click()
    await expect.poll(() => server.requests.length).toBe(1)
    await expect(card(page)).toHaveAttribute('data-status', 'streaming')
    // This one is not tied to a card that closes: only the worker can end it.
    server.holdNextStream()
    const running = translateIdentity(caller, request('Still running'))
    await expect.poll(() => server.requests.length).toBe(2)

    await options.bringToFront()
    await withdraw(options)
    expect((await running).type).toBe('translation.cancelled')
    await expect.poll(() => server.requests.map(({ aborted, completed }) => ({ aborted, completed }))).toEqual([{ aborted: true, completed: false }, { aborted: true, completed: false }])
    await expect(card(page)).toHaveCount(0)
    await expect(notice(caller)).toBeVisible()
    expect(await agreement(options)).toBeUndefined()
    await waitForFramePolicy(page, page.mainFrame(), extensionId, false)

    await agree(options).click()
    await expect(options.getByRole('textbox', { name: 'Provider name' })).toHaveValue('E2E provider')
    await waitForFramePolicy(page, page.mainFrame(), extensionId, true)
    await translateAgain(page)
    expect(server.requests).toHaveLength(3)
})

for (const { language, theme, fontSize, width, height } of [
    { language: 'en', theme: 'light', fontSize: 'default', width: 1280, height: 860 },
    { language: 'zh-CN', theme: 'dark', fontSize: 'large', width: 360, height: 720 },
] as const) {
    test(`the notice and the withdrawal stay readable and accessible (${language}, ${theme}, ${width}px)`, async ({ configureProvider, context, extensionId }, info) => {
        await configureProvider({ apiKey: 'sk-ok', language, theme, fontSize })
        const page = await context.newPage()
        await page.setViewportSize({ width, height })
        await page.goto(`chrome-extension://${extensionId}/options.html`)
        await openGeneralGroup(page, 'privacy')
        await page.getByRole('button', { name: /^(Withdraw|撤回同意)$/ }).click()
        await expectAccessible(page, info, { surface: 'options', locale: language, theme, state: 'withdraw' })
        await page.screenshot({ path: info.outputPath('withdraw.png') })
        await page.getByRole('button', { name: /^(Withdraw now|确认撤回)$/ }).click()
        await expect(notice(page)).toBeFocused()

        const panel = await openPanel(context, extensionId)
        await panel.setViewportSize({ width: 360, height: 720 })
        for (const [surface, target] of [['options', page], ['sidepanel', panel]] as const) {
            await target.bringToFront()
            await expect(notice(target)).toBeVisible()
            await expect(target.locator('html')).toHaveAttribute('lang', language)
            await expectAccessible(target, info, { surface, locale: language, theme, state: 'first-use notice' })
            expect(await target.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)
            await target.screenshot({ path: info.outputPath(`${surface}.png`) })
            await agree(target).scrollIntoViewIfNeeded()
            await target.screenshot({ path: info.outputPath(`${surface}-end.png`) })
        }
    })
}
