import { pageSelectOptions } from '../fixtures/page-controls'
import { chooseGeneralGroup, openGeneralGroup } from '../fixtures/options-navigation'
import type { BrowserContext, Locator, Page } from '@playwright/test'
import { card, expect, selectElementText, test, trigger, openResultOptions, openTaskOptions } from '../fixtures/extension'

/**
 * Resetting settings. The reset only
 * removes the stored key; the worker's "nothing stored → defaults" path does
 * the rest, so history (IndexedDB) is untouched and every page re-reads.
 */
async function openWorkspace(context: BrowserContext, extensionId: string): Promise<Page> {
    const page = await context.newPage()
    await page.goto(`chrome-extension://${extensionId}/sidepanel.html`)
    await expect(page.getByRole('textbox', { name: 'Original' })).toBeVisible()
    return page
}

async function translateInWorkspace(page: Page, text: string): Promise<void> {
    await page.getByRole('textbox', { name: 'Original' }).fill(text)
    await page.getByRole('button', { name: 'Translate', exact: true }).click()
    await expect(page.locator('main')).toHaveAttribute('data-status', 'completed')
}

const resetButton = (target: Page | Locator) => target.getByRole('button', { name: 'Reset all settings', exact: true })
const storedSettings = (page: Page): Promise<unknown> => page.evaluate(async () => (await chrome.storage.local.get('settings')).settings)

async function confirmReset(target: Page | Locator): Promise<void> {
    await resetButton(target).click()
    await expect(target.getByRole('button', { name: 'Keep', exact: true })).toBeVisible()
    await target.getByRole('button', { name: 'Reset now', exact: true }).click()
}

test.describe('settings reset', () => {
    test('unreadable stored settings offer a reset that restores the defaults and reopens the side panel', async ({ corruptSettings, context, extensionId }) => {
        await corruptSettings()
        const options = await context.newPage()
        await options.goto(`chrome-extension://${extensionId}/options.html`)
        await expect(options.getByText('Your stored data has been retained.')).toBeVisible()
        await expect(options.getByText('The stored settings could not be read.')).toBeVisible()
        await expect(options.getByRole('alert').filter({ hasText: 'Stored settings could not be read.' })).toBeVisible()
        await expect(resetButton(options)).toBeVisible()
        await expect(options.getByRole('button', { name: 'Add provider', exact: true })).toHaveCount(0)

        await confirmReset(options)
        await expect(options.locator('.save-state').filter({ hasText: /^Saved$/ })).toBeVisible()
        await expect(options.getByRole('button', { name: 'Add provider', exact: true })).toBeVisible()
        await options.getByRole('button', { name: 'Actions', exact: true }).click()
        expect(await pageSelectOptions(options.getByRole('combobox', { name: 'Action', exact: true }))).toEqual(['Translate', 'Polish', 'Summarize', 'Analyze', 'Big Bang', 'Make Sentences'])
        expect(await storedSettings(options)).toBeUndefined()

        const panel = await openWorkspace(context, extensionId)
        await openTaskOptions(panel)
        expect(await pageSelectOptions(panel.getByRole('combobox', { name: 'Action' }))).toEqual(['Translate', 'Polish', 'Summarize', 'Analyze', 'Big Bang', 'Make Sentences'])
    })

    test('the Reset page resets a working configuration while history stays and pages ask for setup again', async ({ configureProvider, context, extensionId, server, openFixturePage }) => {
        await configureProvider({ apiKey: 'sk-ok', excludedSites: ['blocked.example'] })
        const panel = await openWorkspace(context, extensionId)
        await translateInWorkspace(panel, 'History me.')
        await openResultOptions(panel); await expect(panel.getByText('Saved to history')).toBeVisible()
        expect(server.requests).toHaveLength(1)

        const options = await context.newPage()
        await options.goto(`chrome-extension://${extensionId}/options.html`)
        await expect(options.getByRole('button', { name: 'Add provider', exact: true })).toBeVisible()
        expect(await pageSelectOptions(options.getByRole('combobox', { name: 'Provider', exact: true }))).toEqual(['E2E provider · Default'])
        await openGeneralGroup(options, 'data')
        await chooseGeneralGroup(options, 'learning')
        await expect(options.getByText('1 entry stored · 0 starred.')).toBeVisible()
        await chooseGeneralGroup(options, 'sites')
        await expect(options.locator('.site-list code')).toHaveText(['blocked.example'])
        await chooseGeneralGroup(options, 'reset')
        const section = options.getByRole('region', { name: 'Reset', exact: true })
        await expect(section.getByText('History, vocabulary and the sync connection are kept.')).toBeVisible()

        await confirmReset(section)
        await expect(section.getByRole('status')).toHaveText('Settings were reset to their defaults.')
        await expect(options.locator('.save-state').filter({ hasText: /^Saved$/ })).toBeVisible()
        await chooseGeneralGroup(options, 'sites')
        await expect(options.getByText('No sites are excluded.')).toBeVisible()
        await chooseGeneralGroup(options, 'learning')
        await expect(options.getByText('1 entry stored · 0 starred.')).toBeVisible()
        await options.getByRole('button', { name: 'Providers', exact: true }).click()
        await expect(options.getByRole('combobox', { name: 'Provider', exact: true })).toHaveCount(0)
        await expect(options.getByRole('heading', { name: 'Connect a provider', exact: true })).toBeVisible()
        expect(await storedSettings(options)).toBeUndefined()

        const page = await openFixturePage()
        await selectElementText(page, '#para')
        await trigger(page).click()
        await expect(card(page).locator('.ai-card__error')).toContainText('Setup required')
        expect(server.requests).toHaveLength(1)
    })
})
