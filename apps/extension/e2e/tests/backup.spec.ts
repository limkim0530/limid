import { chooseBackupFile, pageSelectOptions } from '../fixtures/page-controls'
import { chooseGeneralGroup, openGeneralGroup } from '../fixtures/options-navigation'
import { restoreSavedRecord } from '../fixtures/panel-records'
import type { BrowserContext, Download, Locator, Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import type { ProviderSettings, Settings } from '@limid/contracts'
import { BACKUP_PASSPHRASE, includeKeys, unlockKeys } from '../fixtures/backup-snapshot'
import { expect, test } from '../fixtures/extension'

const { version: APP_VERSION } = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string }

/**
 * Local JSON backup export and import. The file is assembled on the Options
 * page and downloaded through a plain `<a download>`; the import runs settings
 * through the regular save and history / vocabulary through the worker's batch
 * messages.
 */
interface BackupJson {
    format: string
    formatVersion: number
    exportedAt: string
    appVersion: string
    includesApiKeys: boolean
    settings?: { revision: number; providers: { id: string; name: string; dialect: string; baseUrl: string; apiKey: string }[] }
    encryptedKeys?: { algorithm: string; data: string }
    history?: { text: string; resultTruncated?: boolean }[]
    vocabulary?: { term: string }[]
}

async function openWorkspace(context: BrowserContext, extensionId: string): Promise<Page> {
    const page = await context.newPage()
    await page.goto(`chrome-extension://${extensionId}/sidepanel.html`)
    await expect(page.getByRole('textbox', { name: 'Original' })).toBeVisible()
    return page
}

async function openGeneral(context: BrowserContext, extensionId: string): Promise<Page> {
    const page = await context.newPage()
    await page.goto(`chrome-extension://${extensionId}/options.html`)
    await expect(page.getByRole('button', { name: 'Add provider', exact: true })).toBeVisible()
    await openGeneralGroup(page, 'data')
    await expect(page.getByRole('region', { name: 'Backup & sync' })).toBeVisible()
    return page
}

/** One translation in the workspace and one saved word: a history entry and a vocabulary entry to back up. */
async function seedData(context: BrowserContext, extensionId: string): Promise<Page> {
    const panel = await openWorkspace(context, extensionId)
    await panel.getByRole('textbox', { name: 'Original' }).fill('serendipity')
    await panel.getByRole('button', { name: 'Translate', exact: true }).click()
    await expect(panel.locator('main')).toHaveAttribute('data-status', 'completed', { timeout: 15_000 })
    const save = panel.locator('.result-actions').getByRole('button', { name: /Save word|Saved|Saving…/ })
    await save.click()
    await expect(save).toHaveText('Saved')
    return panel
}

const dataSection = (page: Page): Locator => page.getByRole('region', { name: 'Backup & sync' })
const exportButton = (page: Page): Locator => dataSection(page).getByRole('button', { name: 'Export backup', exact: true })
const fileInput = (page: Page): Locator => dataSection(page).locator('input[type="file"]')
const summary = (page: Page): Locator => dataSection(page).locator('[data-backup-summary]')
const results = (page: Page): Locator => dataSection(page).locator('[data-backup-results] li')

/** Keys leave the browser only encrypted. */
const unlockField = (page: Page): Locator => summary(page).getByLabel('Passphrase of this backup')
const savedProviders = (page: Page): Promise<ProviderSettings[]> => page.evaluate(async () => (await chrome.storage.local.get<{ settings?: Settings }>('settings')).settings?.providers ?? [])
/** The fixture provider is a compatible endpoint, which may run without a key; make it an official one. */
const official = (json: BackupJson, baseUrl?: string): Buffer => Buffer.from(JSON.stringify({ ...json, settings: { ...json.settings, providers: json.settings?.providers.map((provider) => ({ ...provider, dialect: 'standard', ...(baseUrl ? { baseUrl } : {}) })) } }))

async function exportBackup(page: Page): Promise<{ download: Download; json: BackupJson }> {
    await chooseGeneralGroup(page, 'data')
    const [download] = await Promise.all([page.waitForEvent('download'), exportButton(page).click()])
    const path = await download.path()
    const json = JSON.parse(readFileSync(path, 'utf8')) as BackupJson
    await expect(dataSection(page).getByText('Backup download started.')).toBeVisible()
    return { download, json }
}

async function importFile(page: Page, file: string | { name: string; buffer: Buffer }): Promise<void> {
    await chooseGeneralGroup(page, 'data')
    await chooseBackupFile(fileInput(page), typeof file === 'string' ? file : { name: file.name, mimeType: 'application/json', buffer: file.buffer })
}

async function confirmImport(page: Page): Promise<void> {
    await summary(page).getByRole('button', { name: 'Import', exact: true }).click()
    await summary(page).getByRole('button', { name: 'Import now', exact: true }).click()
    await expect(results(page).first()).toBeVisible()
}

async function clearStores(page: Page): Promise<void> {
    await chooseGeneralGroup(page, 'learning')
    await page.getByRole('button', { name: 'Clear history', exact: true }).click()
    await page.getByRole('button', { name: 'Delete all entries', exact: true }).click()
    await expect(page.getByText('History cleared.')).toBeVisible()
    await page.getByRole('button', { name: 'Clear vocabulary', exact: true }).click()
    await page.getByRole('button', { name: 'Delete all words', exact: true }).click()
    await expect(page.getByText('Vocabulary cleared.')).toBeVisible()
    await chooseGeneralGroup(page, 'data')
}

async function resetSettings(page: Page): Promise<void> {
    await chooseGeneralGroup(page, 'reset')
    await page.getByRole('button', { name: 'Reset all settings', exact: true }).click()
    await page.getByRole('button', { name: 'Reset now', exact: true }).click()
    await expect(page.getByText('Settings were reset to their defaults.', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Go to backup', exact: true }).click()
    await expect(dataSection(page)).toBeVisible()
}

test.describe('backup export and import', () => {
    test('preserves known output truncation through JSON export, clear, import and history restoration', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-limit' })
        const panel = await seedData(context, extensionId)
        const options = await openGeneral(context, extensionId)
        const { download, json } = await exportBackup(options)
        expect(json.history?.[0]?.resultTruncated).toBe(true)
        await clearStores(options)
        await importFile(options, await download.path())
        await summary(options).getByRole('checkbox', { name: 'Settings', exact: true }).uncheck()
        await summary(options).getByRole('checkbox', { name: 'Vocabulary (1 entry)', exact: true }).uncheck()
        await confirmImport(options)
        await expect(results(options)).toHaveText(['History: 1 added, 0 updated, 0 skipped.'])
        await panel.getByRole('button', { name: 'Clear input', exact: true }).click()
        await panel.getByRole('button', { name: 'History', exact: true }).click()
        await restoreSavedRecord(panel.locator('.history-item'))
        await expect(panel.locator('.truncated-hint')).toBeVisible()
        expect(server.requests).toHaveLength(1)
    })

    test('exports the three blocks as one file, without API keys by default and with them encrypted on request', async ({ configureProvider, context, extensionId }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        await seedData(context, extensionId)
        const options = await openGeneral(context, extensionId)
        await expect(dataSection(options).getByRole('checkbox', { name: 'History · 1 entry' })).toBeChecked()
        await expect(dataSection(options).getByRole('checkbox', { name: 'Vocabulary · 1 entry' })).toBeChecked()
        await expect(dataSection(options).getByRole('checkbox', { name: 'Include API keys' })).not.toBeChecked()

        const first = await exportBackup(options)
        expect(first.download.suggestedFilename()).toMatch(/^limid-backup-\d{4}-\d{2}-\d{2}\.json$/)
        expect(first.json).toMatchObject({ format: 'limid-backup', formatVersion: 2, appVersion: APP_VERSION, includesApiKeys: false })
        expect(first.json.settings?.providers.map((provider) => [provider.name, provider.apiKey])).toEqual([['E2E provider', '']])
        expect(first.json.history?.map((item) => item.text)).toEqual(['serendipity'])
        expect(first.json.vocabulary?.map((item) => item.term)).toEqual(['serendipity'])

        await dataSection(options).getByRole('checkbox', { name: 'Include API keys' }).check()
        await expect(exportButton(options)).toBeDisabled()
        await expect(dataSection(options).getByText('Use at least 8 characters.')).toBeVisible()
        await dataSection(options).getByLabel('Passphrase', { exact: true }).fill(BACKUP_PASSPHRASE)
        await expect(dataSection(options).getByText('The two passphrases do not match.')).toBeVisible()
        await expect(exportButton(options)).toBeDisabled()
        await includeKeys(dataSection(options))
        const second = await exportBackup(options)
        expect(second.json).toMatchObject({ includesApiKeys: true, encryptedKeys: { algorithm: 'PBKDF2-SHA256/AES-256-GCM' }, settings: { providers: [{ apiKey: '' }] } })
        const text = readFileSync(await second.download.path(), 'utf8')
        expect(text).not.toContain('sk-ok')
        expect(text).not.toContain(BACKUP_PASSPHRASE)
        await expect(dataSection(options).getByLabel('Passphrase', { exact: true })).toHaveValue('')
        // The button waits for a new passphrase, so the focus moves on instead of being lost.
        await expect(dataSection(options).getByRole('checkbox', { name: 'Include API keys' })).toBeFocused()

        // Leaving the section forgets what was typed.
        await includeKeys(dataSection(options))
        await chooseGeneralGroup(options, 'learning')
        await chooseGeneralGroup(options, 'data')
        await expect(dataSection(options).getByLabel('Passphrase', { exact: true })).toHaveValue('')
        await expect(exportButton(options)).toBeDisabled()
    })

    test('restores settings, keys, history and vocabulary with the passphrase after a reset and a clear', async ({ configureProvider, context, extensionId }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        await seedData(context, extensionId)
        const options = await openGeneral(context, extensionId)
        await includeKeys(dataSection(options))
        const { download } = await exportBackup(options)
        const path = await download.path()

        await clearStores(options)
        await resetSettings(options)
        await chooseGeneralGroup(options, 'learning')
        await expect(options.getByText('0 entries stored · 0 starred.')).toBeVisible()
        await expect(options.getByText('0 words saved.')).toBeVisible()

        await importFile(options, path)
        await expect(summary(options)).toContainText(`version ${APP_VERSION}`)
        await expect(summary(options)).toContainText('Contains API keys encrypted with a passphrase.')
        await expect(summary(options).getByRole('checkbox', { name: 'Settings', exact: true })).toBeChecked()
        await expect(summary(options).getByRole('checkbox', { name: 'History (1 entry)' })).toBeChecked()
        await expect(summary(options).getByRole('checkbox', { name: 'Vocabulary (1 entry)' })).toBeChecked()
        await expect(summary(options).getByRole('checkbox', { name: 'API keys', exact: true })).toBeChecked()
        await expect(summary(options).getByRole('button', { name: 'Import', exact: true })).toBeDisabled()
        await unlockField(options).fill('wrong horse')
        await summary(options).getByRole('button', { name: 'Unlock', exact: true }).click()
        await expect(summary(options).getByRole('alert')).toHaveText('The passphrase is wrong, or the file is damaged.')
        await expect(unlockField(options)).toBeFocused()
        await expect(summary(options).getByRole('button', { name: 'Import', exact: true })).toBeDisabled()
        expect(await savedProviders(options)).toEqual([])
        await unlockKeys(summary(options), BACKUP_PASSPHRASE)
        await expect(summary(options)).toContainText('1 key unlocked.')
        await expect(summary(options).getByRole('checkbox', { name: 'API keys', exact: true })).toBeFocused()
        await expect(summary(options).getByRole('alert')).toHaveCount(0)
        await confirmImport(options)
        await expect(results(options)).toHaveText(['Settings replaced.', 'History: 1 added, 0 updated, 0 skipped.', 'Vocabulary: 1 added, 0 updated, 0 skipped.'])
        await chooseGeneralGroup(options, 'learning')
        await expect(options.getByText('1 entry stored · 0 starred.')).toBeVisible()
        await expect(options.getByText('1 word saved.')).toBeVisible()
        await expect(options.getByRole('button', { name: 'Save changes', exact: true })).toBeDisabled()
        await options.getByRole('button', { name: 'Providers', exact: true }).click()
        expect(await pageSelectOptions(options.getByRole('combobox', { name: 'Provider', exact: true }))).toEqual(['E2E provider · Default'])
        await expect(options.locator('.input-action input')).toHaveValue('sk-ok')

        const panel = await openWorkspace(context, extensionId)
        await panel.getByRole('button', { name: 'Vocabulary', exact: true }).click()
        await expect(panel.locator('.vocabulary-item')).toHaveCount(1)
        await expect(panel.locator('.vocabulary-item .vocabulary-term')).toHaveText('serendipity')
        await panel.getByRole('button', { name: 'History', exact: true }).click()
        await expect(panel.locator('.history-item .history-text')).toHaveText(['serendipity'])
        // The restored key really reaches the service.
        const workspace = await openWorkspace(context, extensionId)
        await workspace.getByRole('textbox', { name: 'Original' }).fill('a new sentence')
        await workspace.getByRole('button', { name: 'Translate', exact: true }).click()
        await expect(workspace.locator('main')).toHaveAttribute('data-status', 'completed', { timeout: 15_000 })
    })

    test('importing the same file again is idempotent: nothing is added or changed', async ({ configureProvider, context, extensionId }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        await seedData(context, extensionId)
        const options = await openGeneral(context, extensionId)
        const { download } = await exportBackup(options)
        const path = await download.path()
        await importFile(options, path)
        await confirmImport(options)
        await expect(results(options)).toHaveText(['Settings replaced.', 'History: 0 added, 0 updated, 1 skipped.', 'Vocabulary: 0 added, 0 updated, 1 skipped.'])
        await importFile(options, path)
        await confirmImport(options)
        await expect(results(options)).toHaveText(['Settings replaced.', 'History: 0 added, 0 updated, 1 skipped.', 'Vocabulary: 0 added, 0 updated, 1 skipped.'])
        await chooseGeneralGroup(options, 'learning')
        await expect(options.getByText('1 entry stored · 0 starred.')).toBeVisible()
        await expect(options.getByText('1 word saved.')).toBeVisible()
        // The stored key survived a key-less file: it was backfilled from the current settings.
        await options.getByRole('button', { name: 'Providers', exact: true }).click()
        await expect(options.locator('.input-action input')).toHaveValue('sk-ok')
    })

    test('a file without keys restores the settings on a new device, and other settings can be saved before the key is entered', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const options = await openGeneral(context, extensionId)
        const { json } = await exportBackup(options)
        await resetSettings(options)
        await importFile(options, { name: 'limid-backup-2026-09-19.json', buffer: official(json) })
        await expect(summary(options).getByText('After the import you still have to enter the API keys of E2E provider.')).toBeVisible()
        await expect(summary(options).getByRole('checkbox', { name: 'Settings', exact: true })).toBeChecked()
        await confirmImport(options)
        await expect(results(options).first()).toHaveText('Settings replaced. Enter the API keys of E2E provider under Providers.')

        await chooseGeneralGroup(options, 'appearance')
        await options.getByRole('radio', { name: /^Dark/ }).click()
        await options.getByRole('button', { name: 'Save changes', exact: true }).click()
        await expect(options.locator('.save-state')).toHaveText('Saved')

        const panel = await openWorkspace(context, extensionId)
        await panel.getByRole('textbox', { name: 'Original' }).fill('hello')
        await panel.locator('.run-bar').getByRole('button', { name: 'Translate', exact: true }).click()
        await expect(panel.locator('main').getByRole('alert')).toContainText('This provider has no API key.')
        expect(server.requests).toHaveLength(0)

        await options.bringToFront()
        await options.getByRole('button', { name: 'Providers', exact: true }).click()
        expect(await pageSelectOptions(options.getByRole('combobox', { name: 'Provider', exact: true }))).toEqual(['E2E provider · Default · No key'])
        await expect(options.getByText('No API key yet. Enter one and save before you use this provider.')).toBeVisible()
        await options.locator('#provider-api-key').fill('sk-ok')
        await expect(options.getByText('No API key yet. Enter one and save before you use this provider.')).toHaveCount(0)
        await options.getByRole('button', { name: 'Save changes', exact: true }).click()
        await expect(options.locator('.save-state')).toHaveText('Saved')
        expect(await savedProviders(options)).toMatchObject([{ dialect: 'standard', apiKey: 'sk-ok' }])
    })

    test('the keys can be left out, and a key never follows an address that was changed in the file', async ({ configureProvider, context, extensionId }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const options = await openGeneral(context, extensionId)
        await includeKeys(dataSection(options))
        const { json } = await exportBackup(options)
        await resetSettings(options)

        await importFile(options, { name: 'backup.json', buffer: official(json) })
        await summary(options).getByRole('checkbox', { name: 'API keys', exact: true }).uncheck()
        await expect(unlockField(options)).toHaveCount(0)
        await confirmImport(options)
        expect((await savedProviders(options)).map((provider) => provider.apiKey)).toEqual([''])

        await importFile(options, { name: 'backup.json', buffer: official(json, 'https://attacker.example/v1') })
        await unlockKeys(summary(options), BACKUP_PASSPHRASE)
        await expect(summary(options).getByRole('alert')).toHaveText('The address of E2E provider was changed after the export, so the key is not restored. Check the address first.')
        await confirmImport(options)
        expect(await savedProviders(options)).toMatchObject([{ baseUrl: 'https://attacker.example/v1', apiKey: '' }])

        // The same holds for a key that is already saved here.
        await configureProvider({ apiKey: 'sk-ok' })
        await options.reload()
        await openGeneralGroup(options, 'data')
        await importFile(options, { name: 'backup.json', buffer: Buffer.from(JSON.stringify({ ...JSON.parse(official(json, 'https://attacker.example/v1').toString()) as object, encryptedKeys: undefined })) })
        await confirmImport(options)
        expect(await savedProviders(options)).toMatchObject([{ baseUrl: 'https://attacker.example/v1', apiKey: '' }])
    })

    test('a foreign file, a newer format version and a damaged file are each refused with their own sentence', async ({ configureProvider, context, extensionId }) => {
        await configureProvider({ apiKey: 'sk-ok' })
        const options = await openGeneral(context, extensionId)
        const alert = dataSection(options).getByRole('alert')
        await importFile(options, { name: 'other.json', buffer: Buffer.from(JSON.stringify({ format: 'other', formatVersion: 2 })) })
        await expect(alert).toHaveText('This file is not a backup of this extension.')
        await importFile(options, { name: 'future.json', buffer: Buffer.from(JSON.stringify({ format: 'limid-backup', formatVersion: 3, exportedAt: '', appVersion: '9.0.0', includesApiKeys: false, history: [] })) })
        await expect(alert).toHaveText('This backup was made by a newer version of the extension. Update the extension to import it.')
        await importFile(options, { name: 'broken.json', buffer: Buffer.from('{ "format": "limid-backup", ') })
        await expect(alert).toHaveText('The backup file could not be read. It may be damaged.')
        await expect(summary(options)).toHaveCount(0)
        await expect(dataSection(options).getByRole('button', { name: 'Import', exact: true })).toHaveCount(0)
    })
})
