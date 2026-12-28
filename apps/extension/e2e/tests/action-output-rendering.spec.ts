import { chooseBackupFile, choosePageSelect, pageSelectValue } from '../fixtures/page-controls'
import { chooseSettingsRadio, openGeneralGroup  } from '../fixtures/options-navigation'
import { restoreSavedRecord, showRecordDetails } from '../fixtures/panel-records'
import type { HistoryItemV1, Locale, OutputRenderingFormat, Settings, WorkbenchSession } from '@limid/contracts'
import type { BrowserContext, Locator, Page } from '@playwright/test'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { commonMessages } from '../../src/i18n/messages/common'
import { optionsMessages } from '../../src/i18n/messages/options'
import { sidepanelMessages } from '../../src/i18n/messages/sidepanel'
import { card, expect, keepPanelInTab, resizeViewport, selectControlText, selectElementText, stopExtensionWorker, test, trigger, retryTranslation, openTaskOptions } from '../fixtures/extension'
import { ACTION_OUTPUT_TEXT, CONTEXTUAL_SOURCE, type FixtureServer } from '../fixtures/fixture-server'

const output = resolve('.output/e2e/action-output-rendering')
mkdirSync(output, { recursive: true })
const source = (page: Page) => page.locator('#workbench-input')
const result = (page: Page) => page.locator('.translation-result')
async function options(context: BrowserContext, extensionId: string, section = 'Actions', locale: Locale = 'en') {
    const page = await context.newPage()
    await page.goto(`chrome-extension://${extensionId}/options.html`)
    if (section === 'Actions') await page.getByRole('button', { name: optionsMessages[locale]['nav.actions'], exact: true }).click()
    else await openGeneralGroup(page, 'data')
    return page
}
async function workspace(context: BrowserContext, extensionId: string) {
    const page = await context.newPage()
    await page.goto(`chrome-extension://${extensionId}/sidepanel.html`)
    await expect(source(page)).toBeVisible()
    return page
}
async function save(page: Page, locale: Locale = 'en') {
    const button = page.getByRole('button', { name: optionsMessages[locale]['save.button'], exact: true })
    await button.click()
    await expect(button).toBeDisabled()
}
async function actionFormat(page: Page, name: string, format: OutputRenderingFormat, locale: Locale = 'en') {
    await page.getByRole('button', { name: optionsMessages[locale]['nav.actions'], exact: true }).click()
    await choosePageSelect(page.getByRole('combobox', { name: optionsMessages[locale]['actions.choose'], exact: true }), { label: name })
    const choice = page.getByRole('radiogroup', { name: optionsMessages[locale]['action.outputRenderingFormat'], exact: true }).locator(`input[value="${format}"]`)
    const unchanged = await choice.isChecked()
    await chooseSettingsRadio(page, optionsMessages[locale]['action.outputRenderingFormat'], format)
    const saveButton = page.getByRole('button', { name: optionsMessages[locale]['save.button'], exact: true })
    if (unchanged && await saveButton.isDisabled()) {
        const selectedId = await pageSelectValue(page.getByRole('combobox', { name: optionsMessages[locale]['actions.choose'], exact: true }))
        const saved = await page.evaluate(async () => (await chrome.storage.local.get('settings')).settings as Settings)
        expect(saved.actions.find(action => action.id === selectedId)?.outputRenderingFormat).toBe(format)
    } else {
        await expect(saveButton).toBeEnabled()
        await save(page, locale)
    }
}
async function globalMarkdown(page: Page, markdown: boolean, locale: Locale = 'en') {
    await openGeneralGroup(page, 'translation')
    const checkbox = page.getByRole('checkbox', { name: optionsMessages[locale]['results.markdown'], exact: true })
    if (await checkbox.isChecked() === markdown) return
    await checkbox.setChecked(markdown)
    await save(page, locale)
}
async function run(page: Page, server: FixtureServer, text = CONTEXTUAL_SOURCE) {
    const before = server.requests.length
    await source(page).fill(text)
    await page.locator('.run-bar > button.primary').click()
    await expect(page.locator('main')).toHaveAttribute('data-status', 'completed')
    await expect.poll(() => server.requests.length).toBe(before + 1)
    await expect.poll(() => server.requests.at(-1)?.completed).toBe(true)
}
async function draft(page: Page): Promise<WorkbenchSession['draft']> {
    return page.evaluate(async () => { const window = await chrome.windows.getCurrent(); const session = (await chrome.storage.session.get(`workbench.window.${window.id}`))[`workbench.window.${window.id}`] as WorkbenchSession | undefined; return session?.draft })
}
async function history(page: Page): Promise<HistoryItemV1[]> {
    return page.evaluate(async () => {
        const request = indexedDB.open('limid', 3)
        request.onupgradeneeded = () => request.transaction?.abort()
        const db = await new Promise<IDBDatabase>((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error ?? new Error('Database open failed')) })
        try {
            const tx = db.transaction('history', 'readonly')
            const done = new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error ?? new Error('Read transaction aborted')) })
            const rows = await new Promise<HistoryItemV1[]>((resolve, reject) => { const read = tx.objectStore('history').getAll(); read.onsuccess = () => resolve(read.result as HistoryItemV1[]); read.onerror = () => reject(read.error ?? new Error('Read failed')) })
            await done
            return rows
        } finally { db.close() }
    })
}
async function rendered(root: Locator, format: OutputRenderingFormat, global: boolean) {
    const markdown = format === 'markdown' || (format === 'inherit' && global)
    await expect(root.locator('script')).toHaveCount(0)
    if (markdown) {
        await expect(root.locator('.ai-markdown strong')).toHaveText('Action output')
        await expect(root.locator('.katex')).toHaveCount(1)
        await expect(root.locator('pre code .hljs-keyword').first()).toBeVisible()
        await expect(root.locator('a[href^="javascript"]')).toHaveCount(0)
    } else {
        await expect(root.locator('.plain')).toHaveText(ACTION_OUTPUT_TEXT)
        await expect(root.locator('strong, .katex, pre')).toHaveCount(0)
    }
}
async function paste(page: Page, expected: string) {
    await page.bringToFront()
    await page.locator('#ta').fill('')
    await page.locator('#ta').focus()
    await page.keyboard.press('Control+V')
    await expect.poll(async () => (await page.locator('#ta').inputValue()).replace(/\r\n/g, '\n')).toBe(expected)
}
async function selectRange(page: Page, start: number, end: number) {
    await source(page).focus()
    await page.keyboard.press('Control+Home')
    for (let index = 0; index < start; index++) await page.keyboard.press('ArrowRight')
    for (let index = start; index < end; index++) await page.keyboard.press('Shift+ArrowRight')
    await page.locator('.lookup-submit').click()
    await expect(page.locator('main')).toHaveAttribute('data-status', 'completed')
}

test.describe('action output format', () => {
    test('edits all three states, creates inherited custom actions and restores missing built-ins with their choices intact', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-output' })
        const settings = await options(context, extensionId)
        await actionFormat(settings, 'Translate', 'text')
        await actionFormat(settings, 'Polish', 'markdown')
        await settings.getByRole('button', { name: 'Add action', exact: true }).click()
        const select = settings.getByRole('radiogroup', { name: 'Result format', exact: true })
        await expect(select.locator('input[value="inherit"]')).toBeChecked()
        await expect(select.locator('.ui-segment > span')).toHaveText(['Follow global', 'Plain text', 'Markdown'])
        await settings.getByRole('button', { name: 'Reorder actions', exact: true }).click()
        await settings.getByRole('button', { name: 'Move New action up', exact: true }).click()
        await save(settings)
        await choosePageSelect(settings.getByRole('combobox', { name: 'Action', exact: true }), 'polish')
        await settings.getByRole('button', { name: 'Delete action', exact: true }).click()
        await settings.getByRole('button', { name: 'Restore missing built-ins', exact: true }).click()
        await save(settings)
        const stored = await settings.evaluate(async () => (await chrome.storage.local.get('settings')).settings as Settings)
        expect(stored.actions.find(action => action.id === 'translate')?.outputRenderingFormat).toBe('text')
        expect(stored.actions.find(action => action.id === 'polish')?.outputRenderingFormat).toBe('inherit')
        expect(stored.actions.find(action => action.kind === 'custom')?.outputRenderingFormat).toBe('inherit')
        expect(server.requests).toHaveLength(0)
    })

    for (const format of ['inherit', 'text', 'markdown'] as const) {
        test(`Panel ${format} keeps raw Copy, history source and live global inheritance`, async ({ configureProvider, context, extensionId, server, openFixturePage }) => {
            await configureProvider({ apiKey: 'sk-output' })
            const settings = await options(context, extensionId)
            await actionFormat(settings, 'Translate', format)
            await globalMarkdown(settings, false)
            const panel = await workspace(context, extensionId)
            await run(panel, server)
            await rendered(result(panel), format, false)
            await panel.locator('.result-actions').getByRole('button', { name: 'Copy', exact: true }).click()
            await expect(panel.locator('.result-actions').getByRole('button', { name: 'Copied', exact: true })).toBeVisible()
            const fixture = await openFixturePage()
            await paste(fixture, ACTION_OUTPUT_TEXT)
            await globalMarkdown(settings, true)
            await rendered(result(panel), format, true)
            await expect(panel.locator('.result-actions').getByRole('button', { name: 'Copied', exact: true })).toBeVisible()
            expect(server.requests).toHaveLength(1)
            const item = (await history(panel))[0]!
            expect(item.outputRenderingFormat).toBe(format)
            await panel.getByRole('button', { name: 'History', exact: true }).click()
            const row = panel.locator('.history-item')
            await showRecordDetails(row)
            await expect(row.locator('.history-output-format')).toHaveText(format === 'inherit' ? 'Follow global' : format === 'text' ? 'Plain text' : 'Markdown')
            await expect(row.locator('.history-result-full')).toHaveText(ACTION_OUTPUT_TEXT)
            await expect(row.locator('.history-result-full strong')).toHaveCount(0)
            await restoreSavedRecord(row)
            await rendered(result(panel), format, true)
            expect(server.requests).toHaveLength(1)
            writeFileSync(resolve(output, 'panel-' + format + '.json'), JSON.stringify({ raw: ACTION_OUTPUT_TEXT, history: await history(panel), requests: server.requests }, null, 2))
        })
        for (const layout of ['standard', 'compact'] as const) {
            test(`Quick ${layout}/${format} keeps inheritance and transfers matching provenance`, async ({ configureProvider, context, extensionId, serviceWorker, server, openFixturePage }) => {
                await configureProvider({ apiKey: 'sk-output', quickCard: { layout } })
                // Keep the native open real while this test's workspace tab remains the only task receiver.
                await serviceWorker.evaluate(() => chrome.sidePanel.setOptions({ path: 'options.html' }))
                const settings = await options(context, extensionId)
                await actionFormat(settings, 'Translate', format)
                await globalMarkdown(settings, false)
                const page = await openFixturePage()
                await selectElementText(page, '#para')
                await trigger(page).click()
                await expect(card(page)).toHaveAttribute('data-status', 'completed')
                await rendered(card(page).locator('.ai-card__text'), format, false)
                await globalMarkdown(settings, true)
                await rendered(card(page).locator('.ai-card__text'), format, true)
                expect(server.requests).toHaveLength(1)
                if (layout === 'compact') await card(page).getByRole('button', { name: 'Show the full card', exact: true }).click()
                await card(page).getByRole('button', { name: 'Copy', exact: true }).click()
                await expect(card(page).getByRole('button', { name: 'Copied', exact: true })).toBeVisible()
                await paste(page, ACTION_OUTPUT_TEXT)
                await keepPanelInTab(context)
                await card(page).getByRole('button', { name: 'Open in side panel', exact: true }).click()
                await expect(card(page)).toHaveCount(0)
                const panel = await workspace(context, extensionId)
                await expect.poll(async () => (await draft(panel))?.outputRenderingFormat).toBe(format)
                await expect.poll(async () => (await draft(panel))?.result).toBe(ACTION_OUTPUT_TEXT)
                await rendered(result(panel), format, true)
                const targets = await context.newCDPSession(panel)
                try {
                    const { targetInfos } = await targets.send('Target.getTargets')
                    expect(targetInfos.filter(target => target.url === panel.url())).toHaveLength(1)
                } finally { await targets.detach() }
                expect(server.requests).toHaveLength(1)
            })
        }
    }

    test('freezes a live Action choice, stops its fragment and uses the changed choice only on explicit Retry', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-output' })
        const settings = await options(context, extensionId)
        await actionFormat(settings, 'Translate', 'text')
        const panel = await workspace(context, extensionId)
        await run(panel, server)
        await panel.getByRole('button', { name: 'History', exact: true }).click()
        await panel.locator('.history-star').click()
        const original = (await history(panel))[0]!
        await panel.getByRole('button', { name: 'Translate workspace', exact: true }).click()
        // Keep the actual response open through both settings edits until Stop aborts it.
        server.holdNextStream()
        await retryTranslation(panel)
        await expect(result(panel)).toContainText('Action output')
        await actionFormat(settings, 'Translate', 'markdown')
        await globalMarkdown(settings, false)
        await expect(panel.locator('.result-format')).toHaveText('Result format: Plain text')
        await panel.locator('.result-toolbar').getByRole('button', { name: 'Stop', exact: true }).click()
        await expect(panel.locator('main')).toHaveAttribute('data-status', 'cancelled')
        await expect.poll(() => server.requests[1]?.aborted).toBe(true)
        await expect.poll(async () => (await draft(panel))?.outputRenderingFormat).toBe('text')
        expect((await history(panel))[0]?.outputRenderingFormat).toBe('text')
        await retryTranslation(panel)
        await expect(panel.locator('main')).toHaveAttribute('data-status', 'completed')
        await rendered(result(panel), 'markdown', false)
        const saved = (await history(panel))[0]!
        expect(saved).toMatchObject({ id: original.id, createdAt: original.createdAt, favorite: true, dedupeKey: original.dedupeKey, outputRenderingFormat: 'markdown', result: ACTION_OUTPUT_TEXT })
        expect(server.requests).toHaveLength(3)
    })

    test('retains an explicit source after Action deletion, History Open, Worker Stop and window draft reopen', async ({ configureProvider, context, extensionId, serviceWorker, server }) => {
        await configureProvider({ apiKey: 'sk-output' })
        const settings = await options(context, extensionId)
        await settings.getByRole('button', { name: 'Add action', exact: true }).click()
        await chooseSettingsRadio(settings, 'Result format', 'text')
        await save(settings)
        const id = await settings.evaluate(async () => ((await chrome.storage.local.get('settings')).settings as Settings).actions.find(action => action.kind === 'custom')!.id)
        const panel = await workspace(context, extensionId)
        await openTaskOptions(panel); await choosePageSelect(panel.getByRole('combobox', { name: 'Action', exact: true }), id)
        await run(panel, server)
        await settings.getByRole('button', { name: 'Delete action', exact: true }).click()
        await save(settings)
        await openTaskOptions(panel); await expect(panel.getByRole('combobox', { name: 'Action', exact: true })).toHaveAttribute("data-value", 'translate')
        await expect(panel.locator('.result-format')).toHaveText('Result format: Plain text')
        await panel.getByRole('button', { name: 'Clear input', exact: true }).click()
        await panel.getByRole('button', { name: 'History', exact: true }).click()
        await restoreSavedRecord(panel.locator('.history-item'))
        await expect.poll(async () => (await draft(panel))?.actionId).toBe(id)
        await expect.poll(async () => (await draft(panel))?.outputRenderingFormat).toBe('text')
        await stopExtensionWorker(context, serviceWorker, panel)
        await panel.close()
        const restored = await workspace(context, extensionId)
        await expect(restored.locator('.result-format')).toHaveText('Result format: Plain text')
        await rendered(result(restored), 'text', true)
        expect(server.requests).toHaveLength(1)
    })

    test('keeps two contextual occurrences and their original range while the same identity changes result format', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-output' })
        const settings = await options(context, extensionId)
        await actionFormat(settings, 'Translate', 'text')
        const panel = await workspace(context, extensionId)
        await source(panel).fill(CONTEXTUAL_SOURCE)
        await selectRange(panel, 4, 8)
        await expect(result(panel)).toContainText('A financial institution')
        const original = (await history(panel))[0]!
        await actionFormat(settings, 'Translate', 'markdown')
        await retryTranslation(panel)
        await expect(panel.locator('main')).toHaveAttribute('data-status', 'completed')
        await expect.poll(async () => (await history(panel))[0]?.outputRenderingFormat).toBe('markdown')
        expect((await history(panel))[0]).toMatchObject({ id: original.id, dedupeKey: original.dedupeKey, contextualLookup: { start: 4, end: 8 } })
        await selectRange(panel, 38, 42)
        await expect(result(panel)).toContainText('The edge of a river')
        expect(await history(panel)).toHaveLength(2)
        await panel.getByRole('button', { name: 'Return to previous task', exact: true }).click()
        await expect.poll(async () => (await draft(panel))?.contextualLookup).toEqual({ start: 4, end: 8 })
        await expect(panel.locator('.lookup-current')).toContainText('bank')
        expect(server.requests).toHaveLength(3)
    })

    test('exports complete current three-state Action and result data and imports it without replay', async ({ configureProvider, context, extensionId, server }) => {
        await configureProvider({ apiKey: 'sk-output' })
        const settings = await options(context, extensionId)
        await actionFormat(settings, 'Translate', 'text')
        await actionFormat(settings, 'Polish', 'markdown')
        await settings.getByRole('button', { name: 'Add action', exact: true }).click()
        await save(settings)
        const stored = await settings.evaluate(async () => (await chrome.storage.local.get('settings')).settings as Settings)
        const custom = stored.actions.find(action => action.kind === 'custom')!.id
        const panel = await workspace(context, extensionId)
        for (const actionId of ['translate', 'polish', custom]) {
            await openTaskOptions(panel); await choosePageSelect(panel.getByRole('combobox', { name: 'Action', exact: true }), actionId)
            await run(panel, server)
        }
        await openGeneralGroup(settings, 'data')
        const segment = settings.locator('[data-backup-segment="export"]')
        const [download] = await Promise.all([settings.waitForEvent('download'), segment.getByRole('button', { name: 'Export backup', exact: true }).click()])
        const path = resolve(output, 'native-current.json')
        await download.saveAs(path)
        const file = JSON.parse(readFileSync(path, 'utf8')) as { settings: Settings; history: HistoryItemV1[]; includesApiKeys: boolean }
        expect(file.settings.actions.map(action => action.outputRenderingFormat)).toContain('text')
        expect(file.settings.actions.map(action => action.outputRenderingFormat)).toContain('markdown')
        expect(file.history.map(item => item.outputRenderingFormat).sort()).toEqual(['inherit', 'markdown', 'text'])
        expect(file.includesApiKeys).toBe(false)
        await chooseBackupFile(settings.locator('input[type="file"]'), path)
        const summary = settings.locator('[data-backup-summary]')
        await summary.getByRole('button', { name: optionsMessages.en['import.run'], exact: true }).click()
        await summary.getByRole('button', { name: 'Import now', exact: true }).click()
        await expect(settings.locator('[data-backup-results]')).toBeVisible()
        expect(server.requests).toHaveLength(3)
        expect((await history(panel)).map(item => item.outputRenderingFormat).sort()).toEqual(['inherit', 'markdown', 'text'])
    })

    for (const block of ['settings', 'history'] as const) for (const defect of ['missing', 'invalid'] as const) {
        test(`rejects ${block} ${defect} output format before a backup summary or any writes`, async ({ configureProvider, context, extensionId, server }) => {
            await configureProvider({ apiKey: 'sk-output' })
            const settings = await options(context, extensionId, 'General')
            const current = await settings.evaluate(async () => (await chrome.storage.local.get('settings')).settings as Settings)
            const text = 'Saved source'
            const row = { schemaVersion: 1, id: 'file', dedupeKey: createHash('sha256').update(JSON.stringify(['limid.history-key', 2, 'translate', 'en', 'ja', text])).digest('hex'), text, result: '**Raw**', outputRenderingFormat: 'text', favorite: false, createdAt: 1, updatedAt: 1, sourceLanguage: 'en', targetLanguage: 'ja', actionId: 'translate', actionName: 'Translate', providerId: 'fixture', providerName: 'Fixture', modelId: 'gpt-4o-mini', surface: 'workbench' }
            const target = block === 'settings' ? current.actions[0]! : row
            if (defect === 'missing') Reflect.deleteProperty(target, 'outputRenderingFormat')
            else Reflect.set(target, 'outputRenderingFormat', 'latex')
            const file = { format: 'limid-backup', formatVersion: 2, exportedAt: new Date(0).toISOString(), appVersion: '0.1.0', includesApiKeys: true, settings: current, history: [row], vocabulary: [] }
            const before = await settings.evaluate(async () => (await chrome.storage.local.get('settings')).settings as Settings)
            await chooseBackupFile(settings.locator('input[type="file"]'), { name: 'current-rejected.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(file)) })
            await expect(settings.locator('[data-backup-summary]')).toHaveCount(0)
            await expect(settings.getByRole('alert').filter({ hasText: commonMessages.en['error.reason.backup-invalid'] })).toBeVisible()
            expect(await settings.evaluate(async () => (await chrome.storage.local.get('settings')).settings as Settings)).toEqual(before)
            expect(await history(settings)).toHaveLength(0)
            expect(server.requests).toHaveLength(0)
        })
    }

    for (const group of [
        { locale: 'en', theme: 'light', width: 1024, format: 'text' },
        { locale: 'en', theme: 'dark', width: 320, format: 'markdown' },
        { locale: 'zh-CN', theme: 'light', width: 320, format: 'inherit' },
        { locale: 'zh-CN', theme: 'dark', width: 1024, format: 'markdown' },
    ] as const) {
        test(`keeps format controls and result provenance usable at ${group.locale}/${group.theme}/${group.width}, short and forced colors`, async ({ configureProvider, context, extensionId, server, openFixturePage }) => {
            await configureProvider({ apiKey: 'sk-output', language: group.locale, theme: group.theme })
            const settings = await options(context, extensionId, 'Actions', group.locale)
            await actionFormat(settings, group.locale === 'zh-CN' ? '翻译' : 'Translate', group.format, group.locale)
            await resizeViewport(settings, { width: group.width, height: 800 })
            const select = settings.getByRole('radiogroup', { name: optionsMessages[group.locale]['action.outputRenderingFormat'], exact: true }).locator('input:checked')
            await select.focus()
            await settings.keyboard.press('Shift+Tab'); await settings.keyboard.press('Tab')
            await expect(select).toBeFocused()
            const panel = await workspace(context, extensionId)
            await resizeViewport(panel, { width: group.width, height: 800 })
            await run(panel, server)
            await expect(panel.locator('.result-format')).toContainText(sidepanelMessages[group.locale]['result.format'].split('{format}')[0]!)
            const page = await openFixturePage()
            await resizeViewport(page, { width: group.width, height: 800 })
            await selectControlText(page, '#ta', 0, 9)
            await trigger(page).click()
            await expect(card(page)).toHaveAttribute('data-status', 'completed')
            await rendered(card(page).locator('.ai-card__text'), group.format, true)
            await panel.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce', colorScheme: 'dark' })
            await resizeViewport(panel, { width: 320, height: 320 })
            await panel.getByRole('button', { name: sidepanelMessages[group.locale]['nav.history'], exact: true }).click()
            const details = await showRecordDetails(panel.locator('.history-item').first())
            await expect(panel.locator('.history-output-format').first()).toBeVisible()
            const open = details.locator('.record-open')
            await expect(open).toHaveCSS('forced-color-adjust', 'auto')
            const colors = await open.evaluate(button => {
                const { color, backgroundColor } = getComputedStyle(button)
                return { color, backgroundColor }
            })
            expect(colors.color).not.toBe(colors.backgroundColor)
            const measures = await Promise.all([settings, panel].map(page => page.evaluate(() => ({ width: innerWidth, scrollWidth: document.documentElement.scrollWidth, buttons: [...document.querySelectorAll('button, select')].filter(node => (node as HTMLElement).offsetParent !== null).map(node => { const rect = node.getBoundingClientRect(); return { width: rect.width, height: rect.height } }) }))))
            for (const measure of measures) {
                expect(measure.scrollWidth).toBeLessThanOrEqual(measure.width)
                expect(measure.buttons.every(button => button.height >= 28)).toBe(true)
            }
            writeFileSync(resolve(output, group.locale + '-' + group.theme + '-' + String(group.width) + '.json'), JSON.stringify({ group, measures, requests: server.requests.length }, null, 2))
        })
    }
})
