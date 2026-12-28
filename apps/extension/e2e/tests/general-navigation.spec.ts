import { chooseBackupFile, choosePageSelect } from '../fixtures/page-controls'
import { chooseSettingsRadio, chooseGeneralGroup, chooseSettingsDestination, openGeneralGroup  } from '../fixtures/options-navigation'
import type { BrowserContext, Page } from '@playwright/test'
import type { Settings } from '@limid/contracts'
import { readFileSync } from 'node:fs'
import { CONFIGURATION_DESTINATIONS, GENERAL_GROUPS } from '../../src/features/settings/general-groups'
import { optionsMessages } from '../../src/i18n/messages/options'
import { blockBox, exportButton, exportSegment, holdReply, includeKeys, nativeCounts, openBackup, resumeReply, seedNative, snapshotEvents, waitHeld } from '../fixtures/backup-snapshot'
import { expect, resizeViewport, test } from '../fixtures/extension'
import { finishPageSpeech, pageSpeech, recordPageSpeech } from '../fixtures/inline-speech'
import { holdSettingsReply, installSettingsReplies, releaseSettingsReply, settingsReplySnapshot, waitSettingsReply } from '../fixtures/settings-replies'
import { cleanupVocabulary, holdVocabularyReply, installVocabularyFault, releaseVocabularyReply, vocabularyReplyEvents, waitVocabularyReply } from '../fixtures/vocabulary-consistency'

async function options(context: BrowserContext, id: string, controlled = false) {
    const page = await context.newPage()
    if (controlled) await installSettingsReplies(page)
    await page.goto(`chrome-extension://${id}/options.html`)
    await expect(page.getByRole('button', { name: /^(Add provider|添加提供方)$/, exact: true })).toBeVisible()
    return page
}
const readSettings = (page: Page): Promise<Settings> => page.evaluate(async () => (await chrome.storage.local.get('settings')).settings as Settings)
const selected = (page: Page) => page.locator('.settings-nav-wide [aria-current="page"]').getAttribute('data-settings-destination')
const destinations = [...CONFIGURATION_DESTINATIONS, ...GENERAL_GROUPS]
const activity = (page: Page) => page.locator('[data-general-activity]')
async function save(page: Page, locale: 'en' | 'zh-CN' = 'en') {
    const button = page.getByRole('button', { name: optionsMessages[locale]['save.button'], exact: true })
    await button.click()
    await expect(button).toBeDisabled()
    await expect(page.locator('.save-state')).toHaveText(optionsMessages[locale]['save.saved'])
}
async function downloadedFile(page: Page) {
    const [download] = await Promise.all([page.waitForEvent('download'), exportButton(page).click()])
    const path = await download.path()
    return { path, file: JSON.parse(readFileSync(path, 'utf8')) as { settings: Settings } }
}
async function chooseFile(page: Page, path: string) {
    await chooseBackupFile(page.locator('[data-backup-segment="import"] input[type="file"]'), path)
    await expect(page.locator('[data-backup-summary]')).toBeVisible()
}

test.describe('General group navigation', () => {
    for (const variant of [
        { locale: 'en', theme: 'light', width: 1024, fontSize: 'default', density: 'comfortable' },
        { locale: 'en', theme: 'dark', width: 320, fontSize: 'large', density: 'compact' },
        { locale: 'zh-CN', theme: 'dark', width: 1024, fontSize: 'large', density: 'compact' },
        { locale: 'zh-CN', theme: 'light', width: 320, fontSize: 'large', density: 'compact' },
    ] as const) {
        test(`all settings destinations and keyboard paths in ${variant.locale}/${variant.theme}/${variant.width}`, async ({ configureProvider, context, extensionId, server }, info) => {
            await configureProvider({ apiKey: 'sk-navigation', language: variant.locale, theme: variant.theme })
            const page = await options(context, extensionId), copy = optionsMessages[variant.locale]
            await resizeViewport(page, { width: variant.width, height: 900 })
            expect(await selected(page)).toBe('providers')
            await openGeneralGroup(page, 'translation')
            await expect(page.getByRole('combobox', { name: copy['general.sourceLanguage'], exact: true })).toBeVisible()
            await expect(page.getByRole('heading', { name: copy['results.title'], level: 3, exact: true })).toBeVisible()
            if (variant.fontSize === 'large') {
                await chooseGeneralGroup(page, 'appearance')
                await choosePageSelect(page.getByRole('combobox', { name: copy['appearance.fontSize'], exact: true }), 'large')
                await chooseSettingsRadio(page, copy['appearance.density'], 'compact')
                await save(page, variant.locale)
            }
            const baseline = await readSettings(page)
            for (const group of destinations) {
                await chooseSettingsDestination(page, group)
                await expect(page.locator('[data-settings-panel]:visible')).toHaveCount(1)
                expect(await selected(page)).toBe(group)
                expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
            }
            await chooseSettingsDestination(page, 'actions')
            await chooseSettingsDestination(page, 'privacy')
            expect(await selected(page)).toBe('privacy')
            await chooseGeneralGroup(page, 'translation')
            if (variant.width === 1024) {
                const nav = page.getByRole('navigation', { name: copy['nav.label'], exact: true })
                const picker = page.getByRole('combobox', { name: copy['nav.choose'], exact: true })
                await expect(picker).toHaveCount(0)
                const buttons = nav.getByRole('button')
                await buttons.first().focus()
                for (let index = 0; index < destinations.length; index++) {
                    if (index > 0) await page.keyboard.press('Tab')
                    await expect(buttons.nth(index)).toBeFocused()
                    await page.keyboard.press(index % 2 ? 'Enter' : 'Space')
                    expect(await selected(page)).toBe(destinations[index])
                    await expect(buttons.nth(index)).toBeFocused()
                }
                await chooseGeneralGroup(page, 'translation')
                await buttons.last().focus(); await page.keyboard.press('Tab')
                await expect(page.getByRole('combobox', { name: copy['general.sourceLanguage'], exact: true })).toBeFocused()
                const appearance = nav.getByRole('button', { name: copy['general.group.appearance'], exact: true })
                await appearance.focus(); await page.keyboard.press('Enter')
                await resizeViewport(page, { width: 320, height: 900 })
                await expect(page.getByRole('combobox', { name: copy['nav.choose'], exact: true })).toBeFocused()
                await resizeViewport(page, { width: 1024, height: 900 })
                await expect(appearance).toBeFocused()
                const currentRadio = page.locator('input[name="theme"]:checked')
                await currentRadio.focus(); await resizeViewport(page, { width: 320, height: 900 })
                await expect(currentRadio).toBeFocused()
                await resizeViewport(page, { width: 1024, height: 900 }); await expect(currentRadio).toBeFocused()
            } else {
                const picker = page.getByRole('combobox', { name: copy['nav.choose'], exact: true })
                await expect(page.getByRole('navigation', { name: copy['nav.label'], exact: true })).toHaveCount(0)
                await picker.click()
                await expect(page.getByRole('listbox').getByRole('group')).toHaveCount(2)
                await page.keyboard.press('Escape')
                await chooseSettingsDestination(page, 'providers'); await picker.focus()
                for (const [index, destination] of destinations.entries()) {
                    if (index > 0) { await expect(picker).toBeFocused(); await page.keyboard.press('ArrowDown'); await expect(page.getByRole('listbox')).toBeVisible(); await expect(page.getByRole('listbox').locator('[data-state="checked"]')).toBeFocused(); await page.keyboard.press('ArrowDown'); await expect(page.getByRole('listbox').locator('[data-value="' + destination + '"]')).toBeFocused(); await page.keyboard.press('Enter') }
                    await expect(picker).toHaveAttribute("data-value", destination)
                    await expect(page.locator(`[data-settings-panel="${destination}"]`)).toBeVisible()
                }
                await chooseSettingsDestination(page, 'translation'); await picker.focus(); await page.keyboard.press('ArrowDown'); await expect(page.getByRole('listbox').locator('[data-state="checked"]')).toBeFocused(); await page.keyboard.press('ArrowDown'); await expect(page.getByRole('listbox').locator('[data-value="appearance"]')).toBeFocused(); await page.keyboard.press('Enter')
                await expect(picker).toHaveAttribute("data-value", 'appearance')
                await expect(picker).toBeFocused()
                await page.keyboard.press('Tab')
                await expect(page.locator('input[name="theme"]:checked')).toBeFocused()
            }
            expect(await readSettings(page)).toEqual(baseline)
            expect(server.requests).toHaveLength(0)
            await page.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' })
            expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
            await page.screenshot({ path: info.outputPath('general-native.png'), fullPage: true })
            await info.attach('navigation', { body: Buffer.from(JSON.stringify({ ...variant, baseline, selected: await selected(page), providerRequests: 0 })), contentType: 'application/json' })
        })
    }

    test('saves combined group edits and retains site inputs, blurred validation, file choices and summary through navigation', async ({ configureProvider, context, extensionId, serviceWorker, server }) => {
        await configureProvider({ apiKey: 'sk-general', language: 'en', theme: 'light' })
        const page = await openBackup(context, extensionId)
        await seedNative(serviceWorker, { history: 2, vocabulary: 2 })
        const original = await downloadedFile(page), keys = await page.evaluate(async () => Object.keys(await chrome.storage.local.get(null)).sort())
        await chooseFile(page, original.path)
        await blockBox(page, 'history').uncheck()
        await includeKeys(exportSegment(page))
        await expect(exportButton(page)).toBeEnabled()
        await chooseSettingsRadio(page, 'Learning file format', 'anki')
        await chooseGeneralGroup(page, 'translation')
        await choosePageSelect(page.getByRole('combobox', { name: 'Target language', exact: true }), 'fr')
        await page.getByRole('checkbox', { name: 'Render Markdown in results', exact: true }).uncheck()
        await chooseGeneralGroup(page, 'sites')
        await page.getByRole('textbox', { name: 'Site to exclude', exact: true }).fill('bad pattern')
        await page.getByRole('region', { name: optionsMessages.en['sites.excludedTitle'], exact: true }).getByRole('button', { name: 'Add', exact: true }).click()
        await page.getByRole('textbox', { name: 'Site to allow', exact: true }).fill('Allow.Example/docs/*')
        await page.getByRole('textbox', { name: 'Site for preferences', exact: true }).fill('Preference.Example/docs/*')
        await chooseGeneralGroup(page, 'appearance')
        await page.getByRole('radio', { name: /^Dark/ }).click()
        await choosePageSelect(page.getByRole('combobox', { name: 'Text size', exact: true }), 'large')
        await chooseSettingsRadio(page, 'Interface density', 'compact')
        expect(await readSettings(page)).toEqual(original.file.settings.providers[0]?.apiKey === '' ? {
            ...original.file.settings, providers: original.file.settings.providers.map(provider => ({ ...provider, apiKey: 'sk-general' })),
        } : original.file.settings)
        await save(page)
        const saved = await readSettings(page)
        expect(saved).toMatchObject({ translation: { targetLanguage: 'fr' }, rendering: { markdown: false, wordHover: false, lookupAutomatically: false, readLookupAloud: false }, appearance: { theme: 'dark', fontSize: 'large', density: 'compact' }, sites: { excluded: [], included: [], overrides: [] } })
        expect(saved.revision).toBe(original.file.settings.revision + 1)
        await chooseSettingsDestination(page, 'providers'); await chooseSettingsDestination(page, 'appearance')
        expect(await selected(page)).toBe('appearance')
        await chooseGeneralGroup(page, 'sites')
        await expect(page.getByRole('textbox', { name: 'Site to exclude', exact: true })).toHaveValue('bad pattern')
        await expect(page.getByRole('textbox', { name: 'Site to allow', exact: true })).toHaveValue('Allow.Example/docs/*')
        await expect(page.getByRole('textbox', { name: 'Site for preferences', exact: true })).toHaveValue('Preference.Example/docs/*')
        await expect(page.getByRole('region', { name: optionsMessages.en['sites.excludedTitle'], exact: true }).getByRole('alert')).toBeVisible()
        await chooseGeneralGroup(page, 'data')
        await expect(page.locator('[data-backup-summary]')).toBeVisible()
        await expect(page.getByRole('radiogroup', { name: 'Learning file format', exact: true }).locator('input[value="anki"]')).toBeChecked()
        await expect(blockBox(page, 'history')).not.toBeChecked()
        await expect(exportSegment(page).getByRole('checkbox', { name: 'Include API keys', exact: true })).toBeChecked()
        for (const field of await exportSegment(page).locator('input[type="password"]').all()) await expect(field).toHaveValue('')
        await expect(exportButton(page)).toBeDisabled()
        await page.locator('[data-backup-summary]').getByRole('button', { name: 'Import', exact: true }).click()
        await chooseGeneralGroup(page, 'privacy'); await chooseGeneralGroup(page, 'data')
        await expect(page.getByRole('button', { name: 'Import now', exact: true })).toHaveCount(0)
        await expect(page.locator('[data-backup-summary]').getByRole('button', { name: 'Import', exact: true })).toBeEnabled()
        expect(await readSettings(page)).toEqual(saved)
        expect(await page.evaluate(async () => Object.keys(await chrome.storage.local.get(null)).sort())).toEqual(keys)
        expect(server.requests).toHaveLength(0)
    })

    test('retires all four pending confirmations on group or top-level departures without issuing their writes', async ({ configureProvider, context, extensionId, serviceWorker, server }) => {
        await configureProvider({ apiKey: 'sk-confirm', language: 'en' })
        const page = await openBackup(context, extensionId)
        await seedNative(serviceWorker, { history: 2, vocabulary: 2 })
        const download = await downloadedFile(page); await chooseFile(page, download.path)
        const baseline = await readSettings(page)
        await chooseGeneralGroup(page, 'learning')
        await page.getByRole('button', { name: 'Clear history', exact: true }).click()
        await page.getByRole('button', { name: 'Clear vocabulary', exact: true }).click()
        await chooseGeneralGroup(page, 'privacy'); await chooseGeneralGroup(page, 'learning')
        await expect(page.getByRole('button', { name: 'Delete all entries', exact: true })).toHaveCount(0)
        await expect(page.getByRole('button', { name: 'Delete all words', exact: true })).toHaveCount(0)
        await chooseGeneralGroup(page, 'reset')
        await page.getByRole('button', { name: 'Reset all settings', exact: true }).click()
        await expect(page.getByRole('button', { name: 'Reset now', exact: true })).toBeVisible()
        await chooseGeneralGroup(page, 'data')
        await page.locator('[data-backup-summary]').getByRole('button', { name: 'Import', exact: true }).click()
        await chooseSettingsDestination(page, 'actions'); await chooseSettingsDestination(page, 'reset')
        await expect(page.getByRole('button', { name: 'Reset all settings', exact: true })).toBeVisible()
        await expect(page.getByRole('button', { name: 'Reset now', exact: true })).toHaveCount(0)
        await chooseSettingsDestination(page, 'data')
        await expect(page.getByRole('button', { name: 'Import now', exact: true })).toHaveCount(0)
        await expect(page.locator('[data-backup-summary]')).toBeVisible()
        expect(await nativeCounts(serviceWorker)).toEqual({ history: 2, vocabulary: 2 })
        expect(await readSettings(page)).toEqual(baseline)
        expect(server.requests).toHaveLength(0)
    })

    for (const phase of ['create', 'page'] as const) {
        test(`keeps a real ${phase} export alive outside General and reports its unread result without focus theft`, async ({ configureProvider, context, extensionId, serviceWorker, server }) => {
            await configureProvider({ apiKey: 'sk-hidden-export', language: 'en' })
            const page = await openBackup(context, extensionId)
            await seedNative(serviceWorker, { history: 2, vocabulary: 2 })
            await holdReply(serviceWorker, phase, phase === 'page' ? 0 : undefined)
            const downloads: unknown[] = []
            page.on('download', value => downloads.push(value))
            const downloading = page.waitForEvent('download')
            await exportButton(page).click(); await waitHeld(serviceWorker, phase)
            await chooseGeneralGroup(page, 'privacy'); await page.getByRole('button', { name: 'Providers', exact: true }).click()
            await expect(activity(page)).toHaveCount(0)
            await resumeReply(serviceWorker); await downloading
            await expect(activity(page)).toHaveCount(0)
            await expect(page.getByRole('button', { name: 'Providers', exact: true })).toBeFocused()
            expect(downloads).toHaveLength(1)
            expect((await snapshotEvents(serviceWorker)).filter(type => type === 'backup.snapshot.release')).toHaveLength(1)
            await chooseGeneralGroup(page, 'data')
            await expect(activity(page)).toHaveCount(0)
            await expect(exportSegment(page).getByRole('status')).toHaveText('Backup download started.')
            await expect(page.locator('[data-settings-destination="data"]')).not.toContainText('New result')
            expect(downloads).toHaveLength(1)
            expect(server.requests).toHaveLength(0)
        })
    }

    for (const outcome of ['success', 'failure'] as const) {
        test(`keeps a native vocabulary clear ${outcome} while hidden and exposes the real terminal without restoring the retired focus`, async ({ configureProvider, context, extensionId, serviceWorker, server }) => {
            await configureProvider({ apiKey: 'sk-learning', language: 'en' })
            const page = await openBackup(context, extensionId)
            await seedNative(serviceWorker, { vocabulary: 2 })
            await chooseGeneralGroup(page, 'learning')
            await page.getByRole('button', { name: 'Clear vocabulary', exact: true }).click()
            await page.getByRole('button', { name: 'Delete all words', exact: true }).press('Escape')
            await expect(page.getByRole('button', { name: 'Clear vocabulary', exact: true })).toBeFocused()
            if (outcome === 'failure') await installVocabularyFault(serviceWorker, 'clear')
            await holdVocabularyReply(serviceWorker, 'clear')
            await page.getByRole('button', { name: 'Clear vocabulary', exact: true }).click()
            await page.getByRole('button', { name: 'Delete all words', exact: true }).click(); await waitVocabularyReply(serviceWorker, 'clear')
            await chooseGeneralGroup(page, 'appearance'); await page.getByRole('button', { name: 'Actions', exact: true }).click()
            await releaseVocabularyReply(serviceWorker, 'clear')
            await expect(activity(page)).toHaveCount(0)
            await expect(page.getByRole('button', { name: 'Actions', exact: true })).toBeFocused()
            expect(await nativeCounts(serviceWorker)).toEqual({ history: 0, vocabulary: outcome === 'success' ? 0 : 2 })
            expect((await vocabularyReplyEvents(serviceWorker)).filter(event => event.type === 'clear')).toHaveLength(1)
            await chooseGeneralGroup(page, 'learning')
            await expect(activity(page)).toHaveCount(0)
            await expect(page.getByRole('button', { name: 'Delete all words', exact: true })).toHaveCount(0)
            if (outcome === 'success') await expect(page.getByText('Vocabulary cleared.', { exact: true })).toBeVisible()
            else await expect(page.getByRole('region', { name: 'Vocabulary settings', exact: true }).getByRole('alert')).toBeVisible()
            expect(server.requests).toHaveLength(0)
            await cleanupVocabulary(serviceWorker)
        })
    }

    for (const operation of ['save', 'reload', 'reset', 'import'] as const) {
        test(`rejects queued navigation under the original native ${operation} Settings lease and keeps the group after release`, async ({ configureProvider, context, extensionId, serviceWorker, server }) => {
            await configureProvider({ apiKey: 'sk-lease', language: 'en', theme: 'light' })
            const page = await options(context, extensionId, true), group = operation === 'reset' ? 'reset' : 'data'
            await openGeneralGroup(page, group)
            if (operation === 'import') { await seedNative(serviceWorker, { history: 1, vocabulary: 1 }); await chooseFile(page, (await downloadedFile(page)).path) }
            if (operation === 'save' || operation === 'reload') {
                await chooseGeneralGroup(page, 'appearance'); await choosePageSelect(page.getByRole('combobox', { name: 'Text size', exact: true }), 'large'); await chooseGeneralGroup(page, 'data')
            }
            if (operation === 'reload') {
                const writer = await options(context, extensionId)
                await openGeneralGroup(writer, 'translation'); await choosePageSelect(writer.getByRole('combobox', { name: 'Target language', exact: true }), 'fr'); await save(writer)
                await expect(page.getByRole('button', { name: 'Discard edits & load latest', exact: true })).toBeVisible()
            }
            const type = operation === 'reload' ? 'management.settings.get' : operation === 'reset' ? 'management.settings.reset' : 'management.settings.save'
            const before = await settingsReplySnapshot(page), held = await holdSettingsReply(page, type)
            if (operation === 'reset') await page.getByRole('button', { name: 'Reset all settings', exact: true }).click()
            if (operation === 'import') await page.locator('[data-backup-summary]').getByRole('button', { name: 'Import', exact: true }).click()
            const trigger = { save: 'Save changes', reload: 'Discard edits & load latest', reset: 'Reset now', import: 'Import now' }[operation]
            await page.getByRole('button', { name: trigger, exact: true }).click(); await waitSettingsReply(page, held)
            await expect(page.locator('.settings-nav-wide button').first()).toBeDisabled()
            await expect(page.getByRole('button', { name: 'Providers', exact: true })).toBeDisabled()
            await page.evaluate(() => {
                document.querySelector<HTMLButtonElement>('[data-settings-destination="privacy"]')!.click()
                const picker = document.querySelector<HTMLButtonElement>('[data-settings-picker]')!
                picker.click()
                const top = document.querySelector<HTMLButtonElement>('[data-settings-destination="actions"]')!
                top.click()
            })
            expect(await selected(page)).toBe(group)
            await releaseSettingsReply(page, held)
            await expect(page.locator('.settings-nav-wide button').first()).toBeEnabled()
            expect(await selected(page)).toBe(group)
            await expect(page.locator('.settings-nav-wide [aria-current="page"]')).toHaveAttribute('data-settings-destination', group)
            expect((await settingsReplySnapshot(page)).counts[type]).toBe((before.counts[type] ?? 0) + 1)
            expect(server.requests).toHaveLength(0)
        })
    }

    test('keeps controlled speech under style adoption and a breakpoint change, stops on departure, and rejects its late error after a new preview', async ({ configureProvider, context, extensionId, server }) => {
        await recordPageSpeech(context)
        await configureProvider({ apiKey: 'sk-speech', language: 'en', theme: 'light' })
        const page = await options(context, extensionId)
        await openGeneralGroup(page, 'speech')
        await page.getByRole('button', { name: 'Add language', exact: true }).click()
        await choosePageSelect(page.getByRole('combobox', { name: 'Voice language', exact: true }), 'en')
        await page.getByRole('slider', { name: 'Speech rate', exact: true }).fill('1.3'); await save(page)
        await page.getByRole('button', { name: 'Preview', exact: true }).click()
        await expect.poll(async () => (await pageSpeech(page)).length).toBe(1)
        const cancels = await page.evaluate(() => (window as unknown as { __inlineSpeech: { cancels: number } }).__inlineSpeech.cancels)
        await resizeViewport(page, { width: 320, height: 900 })
        await chooseGeneralGroup(page, 'speech')
        const twin = await options(context, extensionId)
        await openGeneralGroup(twin, 'appearance'); await twin.getByRole('radio', { name: /^Dark/ }).click()
        await choosePageSelect(twin.getByRole('combobox', { name: 'Interface language', exact: true }), 'zh-CN'); await save(twin, 'zh-CN')
        await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN')
        expect(await page.evaluate(() => (window as unknown as { __inlineSpeech: { cancels: number } }).__inlineSpeech.cancels)).toBe(cancels)
        await chooseGeneralGroup(page, 'privacy')
        expect(await page.evaluate(() => (window as unknown as { __inlineSpeech: { cancels: number } }).__inlineSpeech.cancels)).toBe(cancels + 1)
        expect((await pageSpeech(page))[0]?.cancelled).toBe(true)
        await chooseGeneralGroup(page, 'speech')
        expect(await pageSpeech(page)).toHaveLength(1)
        await page.getByRole('button', { name: '试听', exact: true }).click()
        await finishPageSpeech(page, 0, 'network')
        await expect(page.getByRole('button', { name: '停止', exact: true })).toBeVisible()
        expect(await pageSpeech(page)).toHaveLength(2)
        await finishPageSpeech(page, 1)
        await expect(page.getByRole('button', { name: '试听', exact: true })).toBeVisible()
        expect(server.requests).toHaveLength(0)
    })

    test('voice previews switch directly, keep one Stop after deleting an earlier row, and retire edited/removed rows', async ({ configureProvider, context, extensionId, server }, info) => {
        await recordPageSpeech(context)
        await configureProvider({ apiKey: 'sk-speech', language: 'en', theme: 'light' })
        const page = await options(context, extensionId)
        await openGeneralGroup(page, 'speech')
        const rows = page.locator('.voice-row')
        await page.getByRole('button', { name: 'Add language', exact: true }).click()
        await page.getByRole('button', { name: 'Add language', exact: true }).click()
        await choosePageSelect(rows.nth(1).getByRole('combobox', { name: 'Voice language', exact: true }), 'zh-Hans')
        await page.getByRole('slider', { name: 'Speech rate', exact: true }).fill('1.3'); await save(page)
        await rows.nth(0).getByRole('button', { name: 'Preview', exact: true }).click()
        await expect.poll(async () => (await pageSpeech(page)).length).toBe(1)
        await rows.nth(1).getByRole('button', { name: 'Preview', exact: true }).press('Space')
        await expect.poll(async () => (await pageSpeech(page)).length).toBe(2)
        expect((await pageSpeech(page)).map(call => ({ lang: call.lang, voice: call.voice, rate: call.rate, cancelled: call.cancelled }))).toEqual([
            { lang: 'en-US', voice: 'controlled-en-US', rate: 1.3, cancelled: true },
            { lang: 'zh-CN', voice: 'controlled-zh-CN', rate: 1.3, cancelled: false },
        ])
        expect((await pageSpeech(page))[1]!.text).toContain('这是 Limid 朗读文本的效果。')
        await expect(rows.nth(0).getByRole('button', { name: 'Preview', exact: true })).toHaveAttribute('aria-pressed', 'false')
        await expect(rows.nth(1).getByRole('button', { name: 'Stop', exact: true })).toHaveAttribute('aria-pressed', 'true')
        await expect(rows.locator('.voice-actions [aria-pressed="true"]')).toHaveCount(1)
        await finishPageSpeech(page, 0, 'network')
        await expect(rows.nth(1).getByRole('button', { name: 'Stop', exact: true })).toBeVisible()
        await page.screenshot({ path: info.outputPath('voice-preview-current-row.png') })
        await rows.nth(0).getByRole('button', { name: 'Remove', exact: true }).click()
        await expect(rows).toHaveCount(1)
        await expect(rows.getByRole('button', { name: 'Stop', exact: true })).toHaveAttribute('aria-pressed', 'true')
        expect((await pageSpeech(page))[1]!.cancelled).toBe(false)
        await choosePageSelect(rows.getByRole('combobox', { name: 'Voice language', exact: true }), 'ja')
        await expect(rows.getByRole('button', { name: 'Preview', exact: true })).toHaveAttribute('aria-pressed', 'false')
        expect((await pageSpeech(page))[1]!.cancelled).toBe(true); expect(await pageSpeech(page)).toHaveLength(2)
        await rows.getByRole('button', { name: 'Preview', exact: true }).click()
        await expect.poll(async () => (await pageSpeech(page)).length).toBe(3)
        expect((await pageSpeech(page))[2]).toMatchObject({ lang: 'ja-JP', voice: 'controlled-ja-JP', rate: 1.3 })
        await rows.getByRole('button', { name: 'Stop', exact: true }).click()
        expect((await pageSpeech(page))[2]!.cancelled).toBe(true)
        await rows.getByRole('button', { name: 'Preview', exact: true }).click()
        await expect.poll(async () => (await pageSpeech(page)).length).toBe(4)
        await rows.getByRole('button', { name: 'Remove', exact: true }).click()
        await expect(rows).toHaveCount(0); expect((await pageSpeech(page))[3]!.cancelled).toBe(true)
        await chooseGeneralGroup(page, 'privacy'); await chooseGeneralGroup(page, 'speech')
        expect(await pageSpeech(page)).toHaveLength(4)
        expect(server.requests).toHaveLength(0)
    })

    test('keeps a real file read outside General and retains its actual summary without automatically importing', async ({ configureProvider, context, extensionId, serviceWorker }) => {
        await configureProvider({ apiKey: 'sk-file', language: 'en' })
        const page = await openBackup(context, extensionId)
        await seedNative(serviceWorker, { history: 1, vocabulary: 1 })
        const download = await downloadedFile(page), baseline = await readSettings(page)
        await page.evaluate(() => {
            const descriptor = Object.getOwnPropertyDescriptor(File.prototype, 'text'), read = Reflect.get(File.prototype, 'text')
            let release!: () => void
            const gate = new Promise<void>(resolve => { release = resolve })
            const control = { waiting: false, release, restore: () => { if (descriptor) Object.defineProperty(File.prototype, 'text', descriptor); else Reflect.deleteProperty(File.prototype, 'text') } }
            Object.defineProperty(File.prototype, 'text', { configurable: true, value: async function (this: File) { control.waiting = true; const text = await read.call(this); await gate; return text } })
            Object.assign(window, { __limidE2EFile: control })
        })
        await chooseBackupFile(page.locator('input[type="file"]'), download.path)
        await expect.poll(() => page.evaluate(() => (window as unknown as { __limidE2EFile: { waiting: boolean } }).__limidE2EFile.waiting)).toBe(true)
        await page.getByRole('button', { name: 'Actions', exact: true }).click()
        await expect(activity(page)).toHaveCount(0)
        await page.evaluate(() => (window as unknown as { __limidE2EFile: { release(): void } }).__limidE2EFile.release())
        await expect(activity(page)).toHaveCount(0)
        await expect(page.getByRole('button', { name: 'Actions', exact: true })).toBeFocused()
        await chooseGeneralGroup(page, 'data')
        await expect(page.locator('[data-backup-summary]')).toBeVisible()
        await expect(page.getByRole('button', { name: 'Import now', exact: true })).toHaveCount(0)
        expect(await readSettings(page)).toEqual(baseline)
        await page.evaluate(() => { const current = window as unknown as { __limidE2EFile?: { restore(): void } }; current.__limidE2EFile?.restore(); delete current.__limidE2EFile })
    })

    test('keeps an invalid value and goes to its field only after explicit Review', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-issue', language: 'en' })
        const page = await options(context, extensionId)
        await openGeneralGroup(page, 'learning')
        const baseline = await readSettings(page)
        await page.getByRole('spinbutton', { name: 'Automatic retention target', exact: true }).fill('50')
        await chooseGeneralGroup(page, 'appearance')
        await page.getByRole('button', { name: 'Save changes', exact: true }).click()
        expect(await selected(page)).toBe('appearance')
        await expect(page.locator('[data-settings-destination="learning"]')).toContainText('Check settings')
        await page.getByRole('button', { name: 'Review History & vocabulary', exact: true }).click()
        await expect(page.getByRole('spinbutton', { name: 'Automatic retention target', exact: true })).toBeFocused()
        await expect(page.getByRole('spinbutton', { name: 'Automatic retention target', exact: true })).toHaveValue('50')
        expect(await readSettings(page)).toEqual(baseline)
        await page.getByRole('spinbutton', { name: 'Automatic retention target', exact: true }).fill('1000')
        await expect(page.locator('[data-settings-destination="learning"]')).not.toContainText('Check settings')
        expect(server.requests).toHaveLength(0)
    })

    test('rejects a retired native DOM event without adding the unsubmitted site input or changing the draft', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-retired', language: 'en' })
        const page = await options(context, extensionId)
        await openGeneralGroup(page, 'sites')
        await page.getByRole('textbox', { name: 'Site to exclude', exact: true }).fill('Pending.Example')
        const baseline = await readSettings(page)
        // A deliberately queued old DOM event is a controlled risk case, never a hidden UI navigation helper.
        await page.evaluate(() => {
            const input = document.querySelector<HTMLInputElement>('.site-group input')!, add = input.parentElement!.querySelector<HTMLButtonElement>('button')!
            document.querySelector<HTMLButtonElement>('[data-settings-destination="privacy"]')!.click()
            add.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
        })
        expect(await selected(page)).toBe('privacy')
        await chooseGeneralGroup(page, 'sites')
        await expect(page.getByRole('textbox', { name: 'Site to exclude', exact: true })).toHaveValue('Pending.Example')
        await expect(page.getByRole('button', { name: 'Save changes', exact: true })).toBeDisabled()
        expect(await readSettings(page)).toEqual(baseline)
        expect(server.requests).toHaveLength(0)
    })
})
