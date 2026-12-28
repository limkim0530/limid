import type { BrowserContext, Page } from '@playwright/test'
import { downloadBackup, exportSegment, openBackup, seedNative } from '../fixtures/backup-snapshot'
import { expect, test } from '../fixtures/extension'
import { chooseGeneralGroup, openGeneralGroup } from '../fixtures/options-navigation'

/** The side panel suggests a backup, the settings page remembers the last one. */
const DAY = 24 * 60 * 60_000
interface StoredReminder { version: 1; startedAt?: number; backedUpAt?: number; snoozedUntil?: number }
const openPanel = async (context: BrowserContext, extensionId: string): Promise<Page> => {
    const page = await context.newPage()
    await page.goto(`chrome-extension://${extensionId}/sidepanel.html`)
    await expect(page.getByRole('textbox', { name: 'Original' })).toBeVisible()
    return page
}
const openData = async (context: BrowserContext, extensionId: string): Promise<Page> => {
    const page = await context.newPage()
    await page.goto(`chrome-extension://${extensionId}/options.html`)
    await openGeneralGroup(page, 'data')
    return page
}
const notice = (page: Page) => page.locator('.backup-reminder')
const lastBackup = (page: Page) => exportSegment(page).locator('[data-last-backup]')
const readRecord = (page: Page) => page.evaluate(async () => (await chrome.storage.local.get<{ backupReminder?: StoredReminder }>('backupReminder')).backupReminder)
const writeRecord = (page: Page, record: StoredReminder) => page.evaluate((backupReminder) => chrome.storage.local.set({ backupReminder }), record)

test.describe('backup reminder', () => {
    test('names what is missing, leaves translating alone, opens Data and goes away after a full export', async ({ configureProvider, context, extensionId, server, serviceWorker }) => {
        await configureProvider({ apiKey: 'sk-reminder' })
        const panel = await openPanel(context, extensionId)
        await expect.poll(() => readRecord(panel)).toMatchObject({ version: 1, startedAt: expect.any(Number) })
        await expect(notice(panel)).toHaveCount(0)
        // Opening the panel leaves the database alone; the settings page counts the entries and creates it.
        await (await openBackup(context, extensionId)).close()
        // 20 words and every second of 30 history entries, all changed after the backup.
        await seedNative(serviceWorker, { history: 30, vocabulary: 20, future: true })
        await writeRecord(panel, { version: 1, backedUpAt: Date.now() - 42 * DAY })
        await expect(notice(panel)).toContainText('35 words and starred entries are not backed up yet. Your last backup was 42 days ago.')

        await panel.getByRole('textbox', { name: 'Original' }).fill('A task next to the reminder')
        await panel.getByRole('button', { name: 'Translate', exact: true }).click()
        await expect(panel.locator('main')).toHaveAttribute('data-status', 'completed')
        expect(server.requests).toHaveLength(1)
        await expect(notice(panel)).toBeVisible()

        const pages = context.pages().length
        await notice(panel).getByRole('button', { name: 'Back up', exact: true }).click()
        const options = context.pages().find((page) => page.url().endsWith('/options.html'))!
        await expect(options.locator('[data-settings-panel="data"]')).toBeVisible()
        expect(context.pages()).toHaveLength(pages)
        const before = await lastBackup(options).textContent()
        expect(before).toMatch(/^Last backup: /)

        // A file without the history is not a backup.
        await exportSegment(options).getByRole('checkbox', { name: /^History/ }).uncheck()
        await downloadBackup(options)
        await expect(notice(panel)).toBeVisible()
        await exportSegment(options).getByRole('checkbox', { name: /^History/ }).check()
        const started = Date.now()
        await downloadBackup(options)
        await expect(notice(panel)).toHaveCount(0)
        await expect(lastBackup(options)).not.toHaveText(before!)
        const record = await readRecord(options)
        expect(record?.backedUpAt).toBeGreaterThanOrEqual(started)
        expect(record?.backedUpAt).toBeLessThanOrEqual(Date.now())
        await expect(panel.getByRole('textbox', { name: 'Original' })).toHaveValue('A task next to the reminder')
    })

    test('reminds a user without any backup, and postponing lasts after the panel is opened again', async ({ configureProvider, context, extensionId }) => {
        await configureProvider({ apiKey: 'sk-reminder' })
        const panel = await openPanel(context, extensionId)
        const options = await openData(context, extensionId)
        await expect(lastBackup(options)).toHaveText('Never backed up')
        const startedAt = Date.now() - 30 * DAY
        await writeRecord(panel, { version: 1, startedAt })
        await panel.reload()
        await expect(notice(panel)).toContainText('Your settings, history and vocabulary have never been backed up.')
        await notice(panel).getByRole('button', { name: 'Remind me in 30 days', exact: true }).press('Enter')
        await expect(notice(panel)).toHaveCount(0)
        await expect(panel.getByRole('button', { name: 'Translate workspace', exact: true })).toBeFocused()
        await expect.poll(async () => (await readRecord(panel))?.snoozedUntil ?? 0).toBeGreaterThan(Date.now() + 29 * DAY)
        const answered = () => panel.evaluate(() => chrome.runtime.sendMessage({ version: 1, type: 'backup.reminder.check' }))
        await panel.reload()
        await expect(panel.getByRole('textbox', { name: 'Original' })).toBeVisible()
        expect(await answered()).toMatchObject({ payload: { due: false } })
        await expect(notice(panel)).toHaveCount(0)
        await writeRecord(panel, { version: 1, startedAt, snoozedUntil: Date.now() - 1 })
        await expect(notice(panel)).toBeVisible()
    })

    test('turns off and on with the saved switch', async ({ configureProvider, context, extensionId }) => {
        await configureProvider({ apiKey: 'sk-reminder' })
        const panel = await openPanel(context, extensionId)
        await writeRecord(panel, { version: 1, startedAt: Date.now() - 60 * DAY })
        await expect(notice(panel)).toBeVisible()
        const options = await openData(context, extensionId)
        const reminder = options.getByRole('checkbox', { name: 'Backup reminder', exact: true })
        const save = options.getByRole('button', { name: 'Save changes', exact: true })
        await expect(reminder).toBeChecked()
        await reminder.press('Space')
        await expect(reminder).not.toBeChecked()
        await expect(notice(panel)).toBeVisible()
        await save.click()
        await expect(notice(panel)).toHaveCount(0)
        await options.reload()
        await chooseGeneralGroup(options, 'data')
        await expect(reminder).not.toBeChecked()
        await reminder.press('Space')
        await save.click()
        await expect(notice(panel)).toBeVisible()
        expect(await panel.evaluate(async () => 'backupReminder' in (await chrome.storage.local.get<{ settings: object }>('settings')).settings)).toBe(false)
    })

    test('is turned off for good from the side panel, and on again in the settings', async ({ configureProvider, context, extensionId }) => {
        await configureProvider({ apiKey: 'sk-reminder' })
        const panel = await openPanel(context, extensionId)
        const options = await openData(context, extensionId)
        await writeRecord(panel, { version: 1, startedAt: Date.now() - 60 * DAY })
        await notice(panel).getByRole('button', { name: 'Don’t remind me', exact: true }).press('Enter')
        await expect(notice(panel)).toHaveCount(0)
        await expect(panel.getByRole('button', { name: 'Translate workspace', exact: true })).toBeFocused()
        const reminder = options.getByRole('checkbox', { name: 'Backup reminder', exact: true })
        await expect(reminder).not.toBeChecked()
        await panel.reload()
        await expect(panel.getByRole('textbox', { name: 'Original' })).toBeVisible()
        expect(await panel.evaluate(() => chrome.runtime.sendMessage({ version: 1, type: 'backup.reminder.check' }))).toMatchObject({ payload: { due: false } })
        await expect(notice(panel)).toHaveCount(0)
        await reminder.press('Space')
        await options.getByRole('button', { name: 'Save changes', exact: true }).click()
        await expect(notice(panel)).toBeVisible()
    })

    for (const [locale, text, open, snooze, stop] of [
        ['en', /never been backed up/, 'Back up', 'Remind me in 30 days', 'Don’t remind me'],
        ['zh-CN', '还没有备份过设置、历史和生词。', '去备份', '30 天后再提醒', '不再提醒'],
    ] as const) {
        test(`keeps the buttons and the task reachable in a narrow panel with a large font (${locale})`, async ({ configureProvider, context, extensionId }) => {
            await configureProvider({ apiKey: 'sk-reminder', language: locale, fontSize: 'large' })
            const panel = await context.newPage()
            await panel.setViewportSize({ width: 320, height: 640 })
            await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`)
            await expect(panel.locator('#workbench-input')).toBeVisible()
            await writeRecord(panel, { version: 1, startedAt: Date.now() - 60 * DAY })
            await expect(notice(panel)).toContainText(text)
            for (const name of [open, snooze, stop]) await expect(notice(panel).getByRole('button', { name, exact: true })).toBeInViewport({ ratio: 1 })
            for (const control of ['#workbench-input', '.run-bar > .primary']) await expect(panel.locator(control)).toBeInViewport({ ratio: 1 })
            expect(await panel.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
        })
    }
})
