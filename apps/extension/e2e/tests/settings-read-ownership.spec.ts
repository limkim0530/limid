import { chooseBackupFile, choosePageSelect } from '../fixtures/page-controls'
import { chooseGeneralGroup, chooseSettingsRadio, openGeneralGroup } from '../fixtures/options-navigation'
import type { Settings, WorkbenchSnapshot } from '@limid/contracts'
import { readBackup } from '@limid/contracts/backup'
import type { BrowserContext, Page, TestInfo } from '@playwright/test'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { optionsMessages } from '../../src/i18n/messages/options'
import { sidepanelMessages } from '../../src/i18n/messages/sidepanel'
import { expect, expectFreshWorker, stopExtensionWorker, test } from '../fixtures/extension'
import { nativePublicRows } from '../fixtures/backup-snapshot'
import { NUL_A } from '../fixtures/history-identity-data'
import { LEARNING_WORDS } from '../fixtures/vocabulary-export-data'
import { cleanupSettingsReplies, holdSettingsReply, installSettingsReplies, releaseSettingsReply, settingsReplySnapshot, waitSettingsReply, type SettingsReplyOutcome, type SettingsReplyType } from '../fixtures/settings-replies'

type Language = 'en' | 'zh-CN'
const directory = resolve('.output/e2e/settings-read-ownership')
const envelope = { format: 'limid-backup', formatVersion: 2, exportedAt: '2026-11-14T12:00:00.000Z', appVersion: '0.1.0',
    history: [NUL_A], vocabulary: LEARNING_WORDS.slice(0, 2) }
const saved = (page: Page): Promise<Settings | undefined> => page.evaluate(async () => (await chrome.storage.local.get('settings')).settings as Settings | undefined)
async function options(context: BrowserContext, extensionId: string, initial: { type: SettingsReplyType; outcome: SettingsReplyOutcome }[] = [], _language: Language = 'en') {
    const page = await context.newPage()
    await installSettingsReplies(page, initial)
    await page.goto('chrome-extension://' + extensionId + '/options.html')
    if (!initial.length) await openGeneralGroup(page, 'appearance')
    return page
}
async function panel(context: BrowserContext, extensionId: string, initial: { type: SettingsReplyType; outcome: SettingsReplyOutcome }[] = []) {
    const page = await context.newPage()
    await installSettingsReplies(page, initial)
    await page.goto('chrome-extension://' + extensionId + '/sidepanel.html')
    return page
}
async function target(page: Page, value: string, language: Language = 'en') {
    const text = optionsMessages[language]
    await chooseGeneralGroup(page, 'translation')
    await choosePageSelect(page.getByLabel(text['general.targetLanguage'], { exact: true }), value)
    await page.getByRole('button', { name: text['save.button'], exact: true }).click()
    await expect(page.locator('.save-state')).toHaveText(text['save.saved'])
    await expect(page.getByRole('button', { name: text['save.button'], exact: true })).toBeDisabled()
}
async function choose(page: Page, file: unknown) {
    await chooseGeneralGroup(page, 'data')
    await chooseBackupFile(page.locator('input[type="file"]'), { name: 'current-settings.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(file)) })
    await expect(page.locator('[data-backup-summary]')).toBeVisible()
}
async function importFile(page: Page, file: unknown) {
    await choose(page, file)
    await page.locator('[data-backup-summary]').getByRole('button', { name: 'Import', exact: true }).click()
    await page.locator('[data-backup-summary]').getByRole('button', { name: 'Import now', exact: true }).click()
    await expect(page.locator('[data-backup-results]')).toBeVisible()
    await expect(page.locator('[data-backup-results] .alert')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Export backup', exact: true })).toBeEnabled()
}
async function reset(page: Page) {
    await chooseGeneralGroup(page, 'reset')
    await page.getByRole('button', { name: 'Reset all settings', exact: true }).click()
    await page.getByRole('button', { name: 'Reset now', exact: true }).click()
    await expect(page.locator('.save-state').filter({ hasText: /^Saved$/ })).toBeVisible()
}
async function assertNoReadError(page: Page) {
    await expect(page.getByRole('alert').filter({ hasText: /Could not (?:load|reload|read) settings|无法(?:加载|重新加载|读取)设置/ })).toHaveCount(0)
}
const count = async (page: Page, type: string) => (await settingsReplySnapshot(page)).counts[type] ?? 0
async function record(info: TestInfo, pages: Page[], extra: Record<string, unknown>) {
    const reports = await Promise.all(pages.map(async (page) => ({ url: page.url(), replies: await settingsReplySnapshot(page) })))
    writeFileSync(info.outputPath('settings-ownership.json'), JSON.stringify({ status: 'passed', reports, ...extra }, null, 2) + '\n')
}

async function initialOptionsReply(context: BrowserContext, extensionId: string, outcome: SettingsReplyOutcome, language: Language = 'en') {
    const page = await options(context, extensionId, [{ type: 'management.settings.get', outcome: 'success' }, { type: 'management.settings.get', outcome }], language)
    await waitSettingsReply(page, 1)
    await waitSettingsReply(page, 2)
    await releaseSettingsReply(page, 1)
    await expect(page.getByRole('button', { name: optionsMessages[language]['nav.providers'], exact: true })).toBeDisabled()
    await expect(page.locator('[data-settings-item-name]')).toHaveCount(0)
    return page
}
async function initialPanelSettingsReply(context: BrowserContext, extensionId: string) {
    const page = await panel(context, extensionId, [{ type: 'workbench.settings.get', outcome: 'success' }, { type: 'workbench.settings.get', outcome: 'transport-failure' }])
    await waitSettingsReply(page, 1)
    await waitSettingsReply(page, 2)
    await releaseSettingsReply(page, 1)
    await releaseSettingsReply(page, 2)
    return page
}

test.describe('native Settings read ownership', () => {
    for (const outcome of ['success', 'transport-failure'] as const) {
        test('ignores the initial old Options ' + outcome + ' after another page saves the latest current value', async ({ configureProvider, context, extensionId, server }, info) => {
            await configureProvider({ apiKey: 'sk-test-native', theme: 'light', language: 'en' })
            const writer = await options(context, extensionId)
            const reader = await initialOptionsReply(context, extensionId, outcome)
            await waitSettingsReply(reader, 2)
            await chooseGeneralGroup(writer, 'appearance')
            await writer.getByRole('radio', { name: /^Dark/ }).click()
            await writer.getByRole('button', { name: 'Save changes', exact: true }).click()
            await expect(writer.locator('.save-state').filter({ hasText: /^Saved$/ })).toBeVisible()
            await expect(reader.locator('html')).toHaveAttribute('data-theme', 'dark')
            const current = await saved(writer)
            await releaseSettingsReply(reader, 2)
            await assertNoReadError(reader)
            await expect(reader.locator('html')).toHaveAttribute('data-theme', 'dark')
            expect(await saved(reader)).toEqual(current)
            expect(current?.revision).toBe(1)
            expect(current?.providers[0]?.apiKey).toBe('sk-test-native')
            expect(await count(reader, 'management.settings.get')).toBe(3)
            expect(await count(reader, 'management.settings.save')).toBe(0)
            expect(await count(writer, 'management.settings.save')).toBe(1)
            expect(await count(writer, 'permissions.request')).toBe(0)
            expect(server.requests).toHaveLength(0)
            await record(info, [reader, writer], { currentSettings: current, oldTerminalObserved: true })
        })
    }

    test('keeps the latest error when an older success arrives and recovers on a third current read', async ({ configureProvider, context, extensionId, server }, info) => {
        await configureProvider({ apiKey: 'sk-test-current-error', theme: 'light', language: 'en' })
        const writer = await options(context, extensionId)
        const reader = await initialOptionsReply(context, extensionId, 'success')
        await waitSettingsReply(reader, 2)
        const failed = await holdSettingsReply(reader, 'management.settings.get', 'transport-failure')
        await target(writer, 'fr')
        await waitSettingsReply(reader, failed)
        await releaseSettingsReply(reader, failed)
        await expect(reader.getByRole('alert')).toContainText('Could not load settings')
        await releaseSettingsReply(reader, 2)
        await expect(reader.getByRole('alert')).toContainText('Could not load settings')
        await expect(reader.getByRole('button', { name: 'Providers', exact: true })).toBeDisabled()
        await target(writer, 'de')
        expect(await count(reader, 'management.settings.get')).toBe(3)
        await expect(reader.getByRole('button', { name: 'Providers', exact: true })).toBeDisabled()
        await reader.getByRole('button', { name: optionsMessages.en['load.retry'], exact: true }).click()
        await expect(reader.getByRole('button', { name: 'Providers', exact: true })).toBeVisible()
        await assertNoReadError(reader)
        expect(await count(reader, 'management.settings.get')).toBe(4)
        expect(server.requests).toHaveLength(0)
        await record(info, [reader, writer], { latestFailureWinsOverOldSuccess: true, explicitReloadRecovered: true, notificationDidNotUnlock: true })
    })

    for (const operation of ['save', 'reset', 'import'] as const) {
        for (const outcome of ['success', 'transport-failure'] as const) {
            test('rejects the old read ' + outcome + ' after the real local ' + operation + ' and preserves current database fields', async ({ configureProvider, context, extensionId, serviceWorker, server }, info) => {
                await configureProvider({ apiKey: 'sk-test-mutations', theme: 'light', language: 'en' })
                const writer = await options(context, extensionId)
                await importFile(writer, { ...envelope, includesApiKeys: false })
                const before = await nativePublicRows(serviceWorker)
                const original = await saved(writer)
                if (!original) throw new Error('Missing complete current Settings')
                expect(original.revision).toBe(0)
                const reader = await options(context, extensionId)
                const file = { ...envelope, includesApiKeys: true, settings: { ...original, appearance: { theme: 'dark', language: 'en', fontSize: 'default', density: 'comfortable', accentColor: null } } }
                if (operation === 'import') await choose(reader, file)
                const old = await holdSettingsReply(reader, 'management.settings.get', outcome)
                // Reset keeps revision 0, allowing the reader's explicit Save at revision 0.
                // Reset/import need no stale revision workaround and can follow a normal foreign Save.
                if (operation === 'save') await reset(writer)
                else await target(writer, 'fr')
                await waitSettingsReply(reader, old)
                if (operation === 'save') {
                    await chooseGeneralGroup(reader, 'appearance')
                    await reader.getByRole('radio', { name: /^Dark/ }).click()
                    await reader.getByRole('button', { name: 'Save changes', exact: true }).click()
                    await expect(reader.locator('.save-state').filter({ hasText: /^Saved$/ })).toBeVisible()
                } else if (operation === 'reset') await reset(reader)
                else {
                    await reader.locator('[data-backup-summary]').getByRole('button', { name: 'Import', exact: true }).click()
                    await reader.locator('[data-backup-summary]').getByRole('button', { name: 'Import now', exact: true }).click()
                    await expect(reader.locator('[data-backup-results]')).toContainText('Settings replaced.')
                    await expect(reader.getByRole('button', { name: 'Export backup', exact: true })).toBeEnabled()
                }
                const current = await saved(reader)
                await releaseSettingsReply(reader, old)
                await assertNoReadError(reader)
                expect(await saved(reader)).toEqual(current)
                if (operation === 'reset') {
                    expect(current).toBeUndefined()
                    await expect(reader.locator('html')).not.toHaveAttribute('data-theme', /light|dark/)
                    expect(await count(reader, 'management.settings.reset')).toBe(1)
                } else {
                    await expect(reader.locator('html')).toHaveAttribute('data-theme', 'dark')
                    expect(current?.revision).toBe(operation === 'save' ? 1 : 2)
                    expect(current?.providers[0]?.apiKey).toBe(original.providers[0]?.apiKey)
                    expect(await count(reader, 'management.settings.save')).toBe(1)
                }
                expect(await nativePublicRows(serviceWorker)).toEqual(before)
                expect(await count(reader, 'permissions.request')).toBe(0)
                expect(server.requests).toHaveLength(0)
                if (operation === 'import' && outcome === 'success') {
                    const segment = reader.locator('[data-backup-segment="export"]')
                    const [download] = await Promise.all([reader.waitForEvent('download'), segment.getByRole('button', { name: 'Export backup', exact: true }).click()])
                    const path = info.outputPath('current-after-import.json')
                    await download.saveAs(path)
                    const bytes = readFileSync(path)
                    const parsed = readBackup(JSON.parse(bytes.toString('utf8')) as unknown)
                    expect(parsed.ok).toBe(true)
                    if (!parsed.ok) throw new Error('Current native download failed its complete schema')
                    expect(parsed.file.settings).toEqual({ ...current, providers: current?.providers.map((provider) => ({ ...provider, apiKey: '' })) })
                    expect(parsed.file.history).toEqual(before.history)
                    expect(parsed.file.vocabulary).toEqual(before.vocabulary)
                    expect(await nativePublicRows(serviceWorker)).toEqual(before)
                    expect(await saved(reader)).toEqual(current)
                }
                await record(info, [reader, writer], { operation, currentSettings: current, fullDatabaseFieldsPreserved: true, oldTerminalObserved: true })
            })
        }
    }

    test('coalesces native notifications from two pages during one held Save and sends one current read after release', async ({ configureProvider, context, extensionId, server }, info) => {
        await configureProvider({ apiKey: 'sk-test-coalesced', theme: 'light', language: 'en' })
        const reader = await options(context, extensionId), writer = await options(context, extensionId)
        const baselineReads = await count(reader, 'management.settings.get')
        expect(baselineReads).toBe(2)
        const save = await holdSettingsReply(reader, 'management.settings.save')
        await chooseGeneralGroup(reader, 'appearance')
        await reader.getByRole('radio', { name: /^Dark/ }).click()
        await reader.getByRole('button', { name: 'Save changes', exact: true }).evaluate((button: HTMLButtonElement) => { button.click(); button.click() })
        await waitSettingsReply(reader, save)
        await expect(reader.locator('input[name="theme"]').first()).toBeDisabled()
        await expect(writer.locator('html')).toHaveAttribute('data-theme', 'dark')
        await target(writer, 'fr')
        await target(writer, 'de')
        expect(await count(reader, 'management.settings.get')).toBe(baselineReads)
        expect(await count(reader, 'management.settings.save')).toBe(1)
        await expect.poll(() => count(reader, 'settings-notification')).toBe(3)
        await releaseSettingsReply(reader, save)
        await expect.poll(() => count(reader, 'management.settings.get')).toBe(baselineReads + 1)
        await chooseGeneralGroup(reader, 'translation')
        await expect(reader.getByLabel(optionsMessages.en['general.targetLanguage'], { exact: true })).toHaveAttribute("data-value", 'de')
        expect((await saved(reader))?.revision).toBe(3)
        expect(await count(writer, 'management.settings.save')).toBe(2)
        expect(await count(reader, 'permissions.request')).toBe(0)
        expect(server.requests).toHaveLength(0)
        await record(info, [reader, writer], { pendingNotificationsCoalesced: 3, explicitSaveRequests: 1, finalReadRequests: 1 })
    })

    test('blocks same-tick Discard, Reset and Keep repeats and restores the current native focus targets', async ({ configureProvider, context, extensionId, server }, info) => {
        await configureProvider({ apiKey: 'sk-test-focus', theme: 'light', language: 'en' })
        const reader = await options(context, extensionId), writer = await options(context, extensionId)
        await chooseGeneralGroup(reader, 'appearance')
        await reader.getByRole('radio', { name: /^Dark/ }).click()
        await target(writer, 'fr')
        const reload = await holdSettingsReply(reader, 'management.settings.get')
        const before = await count(reader, 'management.settings.get')
        const discard = reader.getByRole('button', { name: 'Discard edits & load latest', exact: true })
        await discard.focus()
        await discard.evaluate((button: HTMLButtonElement) => { button.click(); button.click() })
        await waitSettingsReply(reader, reload)
        await expect(discard).toBeDisabled()
        expect(await count(reader, 'management.settings.get')).toBe(before + 1)
        await releaseSettingsReply(reader, reload)
        await expect(reader.getByRole('button', { name: 'Appearance', exact: true })).toBeFocused()
        await chooseGeneralGroup(reader, 'reset')
        const resetReply = await holdSettingsReply(reader, 'management.settings.reset')
        await reader.getByRole('button', { name: 'Reset all settings', exact: true }).click()
        const now = reader.getByRole('button', { name: 'Reset now', exact: true })
        await now.focus()
        await now.evaluate((button: HTMLButtonElement) => {
            const keep = Array.from(document.querySelectorAll('button')).find((node) => node.textContent === 'Keep')
            button.click(); button.click(); keep?.click()
        })
        await waitSettingsReply(reader, resetReply)
        await expect(reader.getByRole('button', { name: 'Keep', exact: true })).toBeDisabled()
        expect(await count(reader, 'management.settings.reset')).toBe(1)
        await releaseSettingsReply(reader, resetReply)
        await expect(reader.getByRole('button', { name: 'Reset all settings', exact: true })).toBeFocused()
        expect(await saved(reader)).toBeUndefined()
        expect(server.requests).toHaveLength(0)
        await record(info, [reader, writer], { sameTickRequests: 1, focusRestoredToCurrentTargets: true })
    })

    test('uses the latest successful Settings when a real initial session reply waits', async ({ configureProvider, context, extensionId, server }, info) => {
        await configureProvider({ apiKey: 'sk-test-latest-bootstrap', theme: 'light', language: 'en' })
        const writer = await options(context, extensionId)
        const workspace = await panel(context, extensionId, [{ type: 'workbench.session.get', outcome: 'success' }])
        await waitSettingsReply(workspace, 1)
        await chooseGeneralGroup(writer, 'appearance')
        await writer.getByRole('radio', { name: /^Dark/ }).click()
        await target(writer, 'fr')
        await expect(workspace.locator('html')).toHaveAttribute('data-theme', 'dark')
        await expect(workspace.locator('textarea')).toHaveCount(0)
        await releaseSettingsReply(workspace, 1)
        await expect(workspace.locator('textarea')).toBeVisible()
        await expect(workspace.getByLabel('To', { exact: true })).toHaveAttribute("data-value", 'fr')
        expect(await count(workspace, 'workbench.session.get')).toBe(1)
        // StrictMode mounts the panel twice and each mount asks; forwarding Escape to region capture asks once more.
        expect(await count(workspace, 'windows.getCurrent')).toBe(3)
        expect(await count(workspace, 'workbench.settings.get')).toBe(3)
        expect(server.requests).toHaveLength(0)
        await record(info, [workspace, writer], { latestConfigAtInitialize: true, sessionPreparedOnce: true })
    })

    test('keeps a real session failure distinct after the latest Settings recover', async ({ configureProvider, context, extensionId, server }, info) => {
        await configureProvider({ apiKey: 'sk-test-bootstrap-error', theme: 'light', language: 'en' })
        const writer = await options(context, extensionId)
        const workspace = await panel(context, extensionId, [{ type: 'workbench.session.get', outcome: 'transport-failure' }])
        await waitSettingsReply(workspace, 1)
        await releaseSettingsReply(workspace, 1)
        const error = await workspace.getByRole('alert').textContent()
        expect(error).toBeTruthy()
        await target(writer, 'fr')
        await expect.poll(() => count(workspace, 'workbench.settings.get')).toBe(3)
        await expect(workspace.getByRole('alert')).toHaveText(error ?? '')
        await expect(workspace.locator('textarea')).toHaveCount(0)
        expect(await count(workspace, 'workbench.session.get')).toBe(1)
        expect(server.requests).toHaveLength(0)
        await record(info, [workspace, writer], { bootstrapFailureRetained: true, noBootstrapRetry: true })
    })

    test('keeps the newer native pending notification over a held saved session and consumes only its exact persisted ID', async ({ configureProvider, context, extensionId, server }, info) => {
        await configureProvider({ apiKey: 'sk-test-pending', theme: 'light', language: 'en' })
        const workspace = await panel(context, extensionId, [{ type: 'workbench.session.get', outcome: 'success' }])
        await waitSettingsReply(workspace, 1)
        const snapshot: WorkbenchSnapshot = { outputRenderingFormat: 'inherit' as const, text: 'Newest pending original', result: 'Newest saved result', status: 'completed', sourceLanguage: 'en', targetLanguage: 'fr', providerId: 'e2e', modelId: 'gpt-4o-mini', actionId: 'translate', resultTruncated: false }
        const writer = await options(context, extensionId)
        const windowId = await writer.evaluate(async () => (await chrome.windows.getCurrent()).id)
        if (windowId === undefined) throw new Error('Missing native window for the current session fixture')
        const id = 'test-new-native-pending'
        await writer.evaluate(async ({ windowId, id, snapshot }) => {
            const key = 'workbench.window.' + String(windowId)
            const raw: unknown = (await chrome.storage.session.get(key))[key]
            const session = raw === undefined ? { schemaVersion: 2 } : raw as { schemaVersion: 2; draft?: WorkbenchSnapshot }
            await chrome.storage.session.set({ [key]: { ...session, pending: { id, createdAt: Date.now(), snapshot } } })
        }, { windowId, id, snapshot })
        await expect(workspace.getByRole('button', { name: 'Open received task', exact: true })).toHaveCount(0)
        await releaseSettingsReply(workspace, 1)
        await expect(workspace.locator('textarea')).toHaveValue(snapshot.text)
        await expect(workspace.locator('.translation-result')).toHaveText(snapshot.result)
        expect(await count(workspace, 'workbench.session.get')).toBe(1)
        expect(await count(workspace, 'workbench.handoff.consume')).toBe(1)
        expect((await settingsReplySnapshot(workspace)).consumedIds).toEqual([id])
        const consumed: unknown = await writer.evaluate(async (windowId) => (await chrome.storage.session.get('workbench.window.' + String(windowId)))['workbench.window.' + String(windowId)], windowId)
        expect(consumed).toMatchObject({ schemaVersion: 2, draft: snapshot })
        expect(consumed).not.toHaveProperty('pending')
        expect(server.requests).toHaveLength(0)
        await record(info, [workspace, writer], { newerPendingConsumedOnce: true, consumedId: id, originalResultPreserved: true, nativeCurrentSessionFixture: true })
    })

    test('keeps the current result and form across native Worker Stop, Settings saves, navigation and panel reopen', async ({ configureProvider, context, extensionId, serviceWorker, server }, info) => {
        await configureProvider({ apiKey: 'sk-test-worker', theme: 'light', language: 'en' })
        const writer = await options(context, extensionId)
        const workspace = await panel(context, extensionId)
        await workspace.getByRole('textbox', { name: 'Original' }).fill('Current original for Worker restart')
        await workspace.getByRole('button', { name: 'Translate', exact: true }).click()
        await expect(workspace.locator('main')).toHaveAttribute('data-status', 'completed')
        const result = await workspace.locator('.translation-result').textContent()
        expect(server.requests).toHaveLength(1)
        await stopExtensionWorker(context, serviceWorker, writer)
        await target(writer, 'fr')
        await expectFreshWorker(context, serviceWorker)
        await expect(workspace.getByRole('textbox', { name: 'Original' })).toHaveValue('Current original for Worker restart')
        await expect(workspace.locator('.translation-result')).toHaveText(result ?? '')
        await workspace.getByRole('button', { name: 'Clear input', exact: true }).click()
        await workspace.getByRole('button', { name: 'Back', exact: true }).click()
        await expect(workspace.locator('.translation-result')).toHaveText(result ?? '')
        expect(server.requests).toHaveLength(1)
        const reports = await settingsReplySnapshot(workspace)
        expect(await cleanupSettingsReplies(workspace)).toBe(true)
        await workspace.close()
        const reopened = await panel(context, extensionId)
        await expect(reopened.locator('textarea')).toHaveValue('Current original for Worker restart')
        await expect(reopened.locator('.translation-result')).toHaveText(result ?? '')
        expect(server.requests).toHaveLength(1)
        await record(info, [reopened, writer], { workerStoppedAndAwakened: true, previousWorkspaceReplies: reports, noModelReplay: true })
    })
})

const variants = [
    { language: 'en', fontSize: 'default', density: 'comfortable', accentColor: null, theme: 'light', width: 1024 }, { language: 'en', fontSize: 'default', density: 'comfortable', accentColor: null, theme: 'dark', width: 320 },
    { language: 'zh-CN', fontSize: 'default', density: 'comfortable', accentColor: null, theme: 'light', width: 320 }, { language: 'zh-CN', fontSize: 'default', density: 'comfortable', accentColor: null, theme: 'dark', width: 1024 },
] as const
for (const variant of variants) test.describe('images ' + variant.language + ' ' + variant.theme, () => {
    test.use({ locale: variant.language, colorScheme: variant.theme })
    test('records dirty external change and recovered Panel ready after removing the page controls', async ({ configureProvider, context, extensionId, server }, info) => {
        await configureProvider({ apiKey: 'sk-test-images', language: variant.language, theme: variant.theme })
        const text = optionsMessages[variant.language], panelText = sidepanelMessages[variant.language]
        const writer = await options(context, extensionId, [], variant.language)
        const reader = await initialOptionsReply(context, extensionId, 'transport-failure', variant.language)
        await reader.setViewportSize({ width: variant.width, height: 800 })
        await waitSettingsReply(reader, 2)
        await target(writer, 'fr', variant.language)
        await expect(reader.locator('html')).toHaveAttribute('data-theme', variant.theme)
        await releaseSettingsReply(reader, 2)
        await chooseGeneralGroup(reader, 'translation')
        await choosePageSelect(reader.getByLabel(text['general.targetLanguage'], { exact: true }), 'de')
        await target(writer, 'es', variant.language)
        const discard = reader.getByRole('button', { name: text['external.discard'], exact: true })
        await expect(reader.getByRole('alert')).toContainText(text['external.changed'])
        await expect(reader.getByLabel(text['general.targetLanguage'], { exact: true })).toHaveAttribute("data-value", 'de')
        await discard.focus()
        const readerReplies = await settingsReplySnapshot(reader)
        expect(readerReplies.counts['management.settings.get']).toBe(3)
        expect(await cleanupSettingsReplies(reader)).toBe(true)
        await expect(discard).toBeFocused()
        const workspace = await initialPanelSettingsReply(context, extensionId)
        await workspace.setViewportSize({ width: variant.width, height: 800 })
        await expect(workspace.getByRole('alert')).toHaveCount(1)
        await expect(workspace.locator('textarea')).toHaveCount(0)
        await workspace.locator('.settings-button').focus()
        await target(writer, 'fr', variant.language)
        await expect(workspace.locator('textarea')).toBeVisible()
        await expect(workspace.getByLabel(panelText['field.to'], { exact: true })).toHaveAttribute("data-value", 'fr')
        await expect(workspace.getByRole('alert')).toHaveCount(0)
        await expect(workspace.locator('.settings-button')).toBeFocused()
        await expect(workspace.locator('html')).toHaveAttribute('data-theme', variant.theme)
        const workspaceReplies = await settingsReplySnapshot(workspace)
        expect(workspaceReplies.counts['workbench.settings.get']).toBe(3)
        expect(workspaceReplies.counts['workbench.session.get']).toBe(1)
        expect(workspaceReplies.counts['windows.getCurrent']).toBe(3)
        expect(await cleanupSettingsReplies(workspace)).toBe(true)
        await workspace.locator('textarea').fill(variant.language === 'en' ? 'Ready with the latest configuration.' : '已使用最新配置进入工作台。')
        const screenshotDirectory = join(directory, 'screenshots')
        mkdirSync(screenshotDirectory, { recursive: true })
        const evidence = []
        for (const [page, kind] of [[reader, 'options-dirty'], [workspace, 'panel-recovered']] as const) {
            await page.bringToFront()
            if (kind === 'options-dirty') {
                await discard.focus()
                await page.keyboard.press('Shift+Tab')
                await page.keyboard.press('Tab')
                await expect(discard).toBeFocused()
                expect(await discard.evaluate((button) => button.matches(':focus-visible'))).toBe(true)
            }
            if (kind === 'options-dirty') await page.locator('.settings-content-scroll').evaluate(element => { element.scrollTop = 0 })
            else await page.evaluate(() => scrollTo(0, 0))
            expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
            expect(await page.evaluate(() => '__limidE2E_SettingsReplies' in globalThis)).toBe(false)
            const name = kind + '-' + variant.language + '-' + variant.theme + '-' + String(variant.width) + '.png'
            const path = join(screenshotDirectory, name)
            await page.screenshot({ path })
            const bytes = readFileSync(path)
            evidence.push({ name, path, kind, ...variant, height: 800, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'),
                build: 'chrome-mv3-e2e', pageControlsRemoved: true, actualLocale: await page.locator('html').getAttribute('lang'), actualTheme: await page.locator('html').getAttribute('data-theme') })
        }
        writeFileSync(join(screenshotDirectory, 'images-' + variant.language + '-' + variant.theme + '-' + String(variant.width) + '.json'),
            JSON.stringify({ status: 'passed', evidence, readerReplies, workspaceReplies, userAcceptance: 'pending' }, null, 2) + '\n')
        expect(server.requests).toHaveLength(0)
        writeFileSync(info.outputPath('settings-images.json'), JSON.stringify({ status: 'passed', evidence, readerReplies, workspaceReplies }, null, 2) + '\n')
    })
})

test.describe('edits undone by hand', () => {
    test('clears the unsaved state, and picks up what another page saved meanwhile', async ({ configureProvider, context, extensionId }) => {
        await configureProvider({ apiKey: 'sk-ok', language: 'en', theme: 'light' })
        const page = await options(context, extensionId), state = page.locator('.save-state'), save = page.getByRole('button', { name: 'Save changes', exact: true })
        const theme = (value: string) => chooseSettingsRadio(page, 'Theme', value)
        const before = await saved(page)
        await theme('dark')
        await expect(state).toHaveText('Unsaved changes'); await expect(save).toBeEnabled()
        await theme('light')
        await expect(state).toHaveText('Saved'); await expect(save).toBeDisabled()
        expect(await saved(page)).toEqual(before)

        await theme('dark')
        const other = await options(context, extensionId)
        await target(other, 'ja')
        await expect(page.getByText('Settings changed in another page. Your edits have been kept.', { exact: true })).toBeVisible()
        await theme('light')
        await expect(page.getByText('Settings changed in another page. Your edits have been kept.', { exact: true })).toHaveCount(0)
        await expect(state).toHaveText('Saved')
        await chooseGeneralGroup(page, 'translation')
        await expect(page.getByLabel('Target language', { exact: true })).toHaveAttribute('data-value', 'ja')
        expect((await saved(page))?.appearance.theme).toBe('light')
    })
})
