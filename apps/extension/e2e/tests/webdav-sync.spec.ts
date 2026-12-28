import type { Settings } from '@limid/contracts'
import type { BrowserContext, Page } from '@playwright/test'
import { expectAccessible } from '../fixtures/accessibility'
import { blockBox, nativePublicRows, openBackup, seedNative } from '../fixtures/backup-snapshot'
import { expect, expectFreshWorker, stopExtensionWorker } from '../fixtures/extension'
import { inFreshProfile } from '../fixtures/history-identity'
import { chooseSettingsDestination, chooseSettingsRadio } from '../fixtures/options-navigation'
import { chooseBackupFile } from '../fixtures/page-controls'
import { changeTheme, connect, DROP, fillConnection, save, settingsOf, sync, syncAlert, syncNow, syncResults, syncSegment, test } from '../fixtures/webdav-server'

/** Sync over WebDAV between two real browser profiles. */
const message = (page: Page, request: object): Promise<unknown> => page.evaluate((request) => chrome.runtime.sendMessage({ version: 1, ...request }), request)
async function translate(context: BrowserContext, extensionId: string, text: string): Promise<Page> {
    const panel = await context.newPage()
    await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`)
    await panel.getByRole('textbox', { name: 'Original' }).fill(text)
    await panel.getByRole('button', { name: 'Translate', exact: true }).click()
    await expect(panel.locator('main')).toHaveAttribute('data-status', 'completed', { timeout: 15_000 })
    return panel
}

test.describe('WebDAV sync', () => {
    test('sets up a second device, and brings edits, deletions and settings together', async ({ configureProvider, context, extensionId, serviceWorker, server, webdav }) => {
        test.setTimeout(120_000)
        await configureProvider({ apiKey: 'sk-ok', dialect: 'standard' })
        const first = await openBackup(context, extensionId)
        await seedNative(serviceWorker, { history: 3, vocabulary: 4 })

        await fillConnection(first, webdav, { password: 'wrong' })
        await syncSegment(first).getByRole('button', { name: 'Connect and sync', exact: true }).click()
        await expect(syncAlert(first)).toHaveText('The server refused access. Check the address, user name and password.')
        expect(await first.evaluate(async () => 'sync' in await chrome.storage.local.get('sync'))).toBe(false)
        await connect(first, webdav)
        await expect(syncResults(first)).toHaveText(['Settings: sent to the server.', 'Vocabulary: 4 sent.'])
        expect([...webdav.dav.files.keys()].sort()).toEqual(['/dav/limid/settings.json', '/dav/limid/vocabulary.json'])
        for (const { text } of webdav.dav.files.values()) expect(text).not.toMatch(/sk-ok|secret/)

        await inFreshProfile(async (otherContext, otherId, otherWorker) => {
            const second = await openBackup(otherContext, otherId)
            await connect(second, webdav, { history: true })
            await expect(syncResults(second)).toHaveText(['Settings: updated from the server.', 'Vocabulary: 4 added here.', 'History: no changes.'])
            await expect(blockBox(second, 'vocabulary')).toHaveAccessibleName('Vocabulary · 4 entries')
            await expect(syncSegment(second).locator('.notice')).toHaveText('Enter the API keys of E2E provider under Providers to use them on this device.')
            expect((await nativePublicRows(otherWorker)).vocabulary).toEqual((await nativePublicRows(serviceWorker)).vocabulary)

            await chooseSettingsDestination(second, 'providers')
            await second.getByLabel('API key', { exact: true }).fill('sk-ok')
            await save(second)
            await chooseSettingsDestination(second, 'data')
            const panel = await translate(otherContext, otherId, 'serendipity')
            expect(server.requests).toHaveLength(1)
            const saveWord = panel.locator('.result-actions').getByRole('button', { name: /Save word|Saved|Saving…/ })
            await saveWord.click()
            await expect(saveWord).toHaveText('Saved')
            await message(panel, { type: 'vocabulary.forget', id: 'seed-v0' })

            expect(await sync(second)).toEqual(['Settings: no changes.', 'Vocabulary: 2 sent.', 'History: 1 sent.'])
            expect(webdav.dav.json('settings.json')).toMatchObject({ settings: { providers: [{ apiKey: '' }] } })
            await syncSegment(first).getByRole('checkbox', { name: 'History', exact: true }).check()
            await expect(syncSegment(first)).toContainText('unencrypted')
            await expect(syncNow(first)).toBeEnabled()
            expect(await sync(first)).toEqual(['Settings: no changes.', 'Vocabulary: 1 added here, 1 deleted here.', 'History: 1 added here, 3 sent.'])
            await sync(second)
            expect(await nativePublicRows(otherWorker)).toEqual(await nativePublicRows(serviceWorker))
            expect((await settingsOf(first)).providers[0]?.apiKey).toBe('sk-ok')
            expect((await settingsOf(second)).providers[0]?.apiKey).toBe('sk-ok')

            // Different settings are combined, the same one is asked about.
            await changeTheme(first, 'dark')
            await chooseSettingsDestination(second, 'learning')
            await second.locator('#settings-history-limit').fill('500')
            await save(second)
            await chooseSettingsDestination(second, 'data')
            await sync(first)
            expect((await sync(second))[0]).toBe('Settings: changes from both sides combined.')
            await sync(first)
            for (const page of [first, second]) expect(await settingsOf(page)).toMatchObject({ appearance: { theme: 'dark' }, history: { maxItems: 500 } })

            for (const [mine, theirs, choice, result] of [['light', 'system', 'Use this device’s', 'system'], ['dark', 'light', 'Use the server’s', 'dark']] as const) {
                await changeTheme(first, mine)
                await changeTheme(second, theirs)
                await sync(first)
                await sync(second)
                const conflict = syncSegment(second).locator('[data-sync-conflict]')
                await expect(conflict).toContainText('changed on this device and on the server: Appearance.')
                expect((await settingsOf(second)).appearance.theme).toBe(theirs)
                await conflict.getByRole('button', { name: choice, exact: true }).click()
                await expect(conflict).toHaveCount(0)
                await expect(syncNow(second)).toBeEnabled()
                await sync(first)
                for (const page of [first, second]) expect((await settingsOf(page)).appearance.theme).toBe(result)
            }
        })
    })

    test('continues after a dropped connection and a stopped worker, waits for unsaved changes, and leaves the files when disconnected', async ({ configureProvider, context, extensionId, serviceWorker, webdav }) => {
        test.setTimeout(90_000)
        await configureProvider({ apiKey: 'sk-ok' })
        const page = await openBackup(context, extensionId)
        await connect(page, webdav)
        await seedNative(serviceWorker, { vocabulary: 3 })
        webdav.dav.before = (request) => request.method === 'PUT' && request.path.endsWith('vocabulary.json') ? DROP : undefined
        await sync(page)
        await expect(syncAlert(page)).toHaveText('Could not reach the server. Check the address and your connection.')
        expect(webdav.dav.files.has('/dav/limid/vocabulary.json')).toBe(false)
        webdav.dav.before = undefined

        const settings = await page.evaluate(() => chrome.runtime.getURL('options.html'))
        await stopExtensionWorker(context, serviceWorker, page)
        await page.goto(settings)
        await chooseSettingsDestination(page, 'data')
        await expect(syncAlert(page)).toHaveText('Could not reach the server. Check the address and your connection.')
        await expectFreshWorker(context, serviceWorker)
        expect(await sync(page)).toEqual(['Settings: no changes.', 'Vocabulary: 3 sent.'])
        await expect(syncAlert(page)).toHaveCount(0)

        await chooseSettingsDestination(page, 'appearance')
        await chooseSettingsRadio(page, 'Theme', 'dark')
        await chooseSettingsDestination(page, 'data')
        await expect(syncNow(page)).toBeDisabled()
        await expect(syncSegment(page)).toContainText('Save or discard your changes first.')
        await save(page)
        expect(await sync(page)).toEqual(['Settings: sent to the server.', 'Vocabulary: no changes.'])

        await syncSegment(page).getByRole('button', { name: 'Disconnect', exact: true }).click()
        await syncSegment(page).getByRole('button', { name: 'Disconnect now', exact: true }).click()
        await expect(syncSegment(page).getByRole('button', { name: 'Set up sync', exact: true })).toBeFocused()
        expect(await page.evaluate(async () => 'sync' in await chrome.storage.local.get('sync'))).toBe(false)
        expect(webdav.dav.files.size).toBe(2)

        // Without a connection the clearing stays here, and a cloud file is an ordinary backup.
        await message(page, { type: 'vocabulary.clear' })
        await page.reload()
        await chooseSettingsDestination(page, 'data')
        await chooseBackupFile(page.locator('[data-settings-panel="data"] input[type="file"]'), { name: 'vocabulary.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(webdav.dav.json('vocabulary.json'))) })
        const summary = page.locator('[data-backup-summary]')
        await summary.getByRole('button', { name: 'Import', exact: true }).click()
        await summary.getByRole('button', { name: 'Import now', exact: true }).click()
        await expect(page.locator('[data-backup-segment="import"] [data-backup-results] li')).toHaveText(['Vocabulary: 3 added, 0 updated, 0 skipped.'])
    })

    test('works with a server that needs no login, and switches an existing connection to it', async ({ configureProvider, context, extensionId, webdav }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const page = await openBackup(context, extensionId)
        await connect(page, webdav)
        webdav.dav.credentials = undefined
        webdav.dav.requests.length = 0
        await syncSegment(page).getByRole('button', { name: 'Change connection', exact: true }).click()
        await connect(page, webdav, { user: '', password: '' })
        await expect(syncAlert(page)).toHaveCount(0)
        expect(webdav.dav.requests.length).toBeGreaterThan(1)
        expect(webdav.dav.requests.filter(({ headers }) => 'authorization' in headers)).toEqual([])
        await changeTheme(page, 'dark')
        await sync(page)
        expect(webdav.dav.json('settings.json')).toMatchObject({ settings: { appearance: { theme: 'dark' } } })
    })

    for (const [locale, theme, width] of [['en', 'light', 1280], ['zh-CN', 'dark', 1280], ['zh-CN', 'light', 390]] as const) {
        test(`stays readable and accessible in every state (${locale}, ${theme}, ${width}px)`, async ({ configureProvider, context, extensionId, serviceWorker, webdav }, info) => {
            await configureProvider({ apiKey: 'sk-ok', language: locale, theme })
            const page = await openBackup(context, extensionId, locale)
            await page.setViewportSize({ width, height: 900 })
            const shot = async (name: string): Promise<void> => {
                await syncSegment(page).evaluate((element) => { element.scrollIntoView({ block: 'center' }) })
                expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
                await page.screenshot({ path: info.outputPath(`${name}.png`) })
            }
            await shot('1-unconnected')
            await fillConnection(page, webdav, { history: true, locale })
            await shot('2-form')
            await expectAccessible(page, info, { surface: 'options', locale, theme, state: 'sync-form' })
            await seedNative(serviceWorker, { history: 2, vocabulary: 3 })
            await connect(page, webdav, { history: true, locale })
            await shot('3-results')
            await expectAccessible(page, info, { surface: 'options', locale, theme, state: 'sync-connected' })
            const cloud = webdav.dav.json('settings.json') as { settings: Settings }
            webdav.dav.put('settings.json', { ...cloud, settings: { ...cloud.settings, appearance: { ...cloud.settings.appearance, density: 'compact' }, history: { ...cloud.settings.history, maxItems: 700 } } })
            webdav.dav.put('vocabulary.json', '{')
            await page.evaluate(async () => {
                const { settings } = await chrome.storage.local.get<{ settings: Settings }>('settings')
                await chrome.storage.local.set({ settings: { ...settings, revision: settings.revision + 1, appearance: { ...settings.appearance, density: 'comfortable', fontSize: 'large' }, history: { ...settings.history, maxItems: 900 } } })
            })
            await page.reload()
            await chooseSettingsDestination(page, 'data')
            await sync(page, locale)
            await expect(syncSegment(page).locator('[data-sync-conflict]')).toBeVisible()
            await shot('4-conflict-and-failure')
            await expectAccessible(page, info, { surface: 'options', locale, theme, state: 'sync-conflict' })
            await webdav.close()
            await sync(page, locale)
            await expect(syncAlert(page)).toBeVisible()
            await shot('5-offline')
        })
    }
})
