import { chooseBackupFile, choosePageSelect, pageSelectOptions } from '../fixtures/page-controls'
import { chooseGeneralGroup, openGeneralGroup } from '../fixtures/options-navigation'
import { deleteSavedRecord, restoreSavedRecord } from '../fixtures/panel-records'
import type { HistoryImportResult, HistoryItemV1, HistoryListQuery, HistoryPage, HistoryStats, Settings, VocabularyItemV1 } from '@limid/contracts'
import type { BackupFileV1 } from '@limid/contracts/backup'
import type { BrowserContext, Page, TestInfo, Worker } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { card, expect, expectFreshWorker, resizeViewport, selectElementText, stopExtensionWorker, test, trigger, openTaskOptions } from '../fixtures/extension'

const languages = {
    en: { history: 'History', workspace: 'Translate workspace', general: 'General', favorites: 'Starred only', clear: 'Clear all history', deleteAll: 'Delete all entries', keep: 'Keep', search: 'Search history', target: 'Automatic retention target', settingsHistory: 'History settings', import: 'Import', importNow: 'Import now', export: 'Export backup' },
    'zh-CN': { history: '历史记录', workspace: '翻译工作台', general: '常规', favorites: '仅星标', clear: '清空全部历史', deleteAll: '删除全部记录', keep: '保留', search: '搜索历史记录', target: '自动保留目标', settingsHistory: '历史记录设置', import: '导入', importNow: '立即导入', export: '导出备份' },
} as const
type Language = keyof typeof languages
const entry = (index: number, extra: Partial<HistoryItemV1> = {}): HistoryItemV1 => ({ outputRenderingFormat: 'inherit' as const, favorite: false, schemaVersion: 1, id: `h-${index}`, dedupeKey: index.toString(16).padStart(64, '0'), createdAt: 1, updatedAt: index + 1, text: `Archive passage ${index}.`, result: `Stored result ${index}.`, actionId: 'translate', actionName: 'Translate', providerId: 'e2e', providerName: 'E2E provider', modelId: 'gpt-4o-mini', sourceLanguage: 'auto', targetLanguage: 'zh-Hans', surface: 'workbench', ...extra })

async function workspace(context: BrowserContext, extensionId: string) {
    const page = await context.newPage()
    await page.goto(`chrome-extension://${extensionId}/sidepanel.html`)
    await expect(page.locator('#workbench-input')).toBeVisible()
    return page
}
async function options(context: BrowserContext, extensionId: string, language: Language = 'en') {
    const page = await context.newPage()
    await page.goto(`chrome-extension://${extensionId}/options.html`)
    await openGeneralGroup(page, 'learning')
    await expect(page.locator('input[aria-label="' + languages[language].target + '"]')).toBeVisible()
    return page
}
async function showHistory(page: Page, language: Language = 'en') {
    await page.getByRole('button', { name: languages[language].history, exact: true }).click()
    await expect(page.locator('.history-panel')).toHaveAttribute('aria-busy', 'false')
}
async function translate(page: Page, text: string) {
    await page.locator('#workbench-input').fill(text)
    await page.locator('.run-bar').getByRole('button', { name: /^(Translate|翻译)$/ }).click()
    await expect(page.locator('main')).toHaveAttribute('data-status', 'completed')
}
async function importRows(page: Page, items: HistoryItemV1[]): Promise<HistoryImportResult> {
    const response = await page.evaluate(async (items) => {
        const raw: unknown = await chrome.runtime.sendMessage({ version: 1, type: 'history.import', payload: { items } })
        return raw as { type: string; payload: HistoryImportResult }
    }, items)
    expect(response.type).toBe('history.imported')
    return response.payload
}
async function stats(page: Page): Promise<HistoryStats> {
    const response = await page.evaluate(async () => {
        const raw: unknown = await chrome.runtime.sendMessage({ version: 1, type: 'history.stats' })
        return raw as { type: string; payload: HistoryStats }
    })
    expect(response.type).toBe('history.stats')
    return response.payload
}
async function history(page: Page, query: HistoryListQuery = { limit: 100 }): Promise<HistoryPage> {
    const response = await page.evaluate(async (query) => {
        const raw: unknown = await chrome.runtime.sendMessage({ version: 1, type: 'history.list', payload: query })
        return raw as { type: string; payload: HistoryPage }
    }, query)
    expect(response.type).toBe('history.page')
    return response.payload
}
async function retention100(page: Page, language: Language = 'en') {
    await chooseGeneralGroup(page, 'learning')
    await page.getByLabel(languages[language].target, { exact: true }).fill('100')
    await page.getByRole('button', { name: /^(Save changes|保存更改)$/ }).click()
    await expect(page.getByRole('button', { name: /^(Save changes|保存更改)$/ })).toBeDisabled()
}
async function chooseAndImport(page: Page, file: string | BackupFileV1, language: Language = 'en', onlyHistory = false) {
    await chooseGeneralGroup(page, 'data')
    const data = typeof file === 'string' ? file : { name: 'history.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(file)) }
    await chooseBackupFile(page.locator('[data-backup-segment="import"] input[type="file"]'), data)
    const summary = page.locator('[data-backup-summary]')
    if (onlyHistory) {
        const settings = summary.getByRole('checkbox', { name: /^(Settings|设置)$/ })
        const vocabulary = summary.getByRole('checkbox', { name: /^(Vocabulary|生词本)/ })
        if (await settings.count()) await settings.uncheck()
        if (await vocabulary.count()) await vocabulary.uncheck()
    }
    await summary.getByRole('button', { name: languages[language].import, exact: true }).click()
    await summary.getByRole('button', { name: languages[language].importNow, exact: true }).click()
    await expect(page.locator('[data-backup-results]')).toBeVisible()
}
const envelope = { format: 'limid-backup' as const, formatVersion: 2 as const, exportedAt: '2026-11-13T18:00:00.000Z', appVersion: '0.1.0', includesApiKeys: false }
async function screenshot(page: Page, testInfo: TestInfo, name: string) {
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await page.screenshot({ path: testInfo.outputPath(name) })
}

/** Only this test's fresh profile is affected; the production build contains no injection. */
async function failHistoryPut(worker: Worker, text?: string) {
    await worker.evaluate((text) => {
        const scope = globalThis as typeof globalThis & { __limidE2EOriginalHistoryPut?: typeof IDBObjectStore.prototype.put }
        scope.__limidE2EOriginalHistoryPut = Reflect.get(IDBObjectStore.prototype, 'put')
        IDBObjectStore.prototype.put = function (this: IDBObjectStore, value: unknown, key?: IDBValidKey) {
            if (this.name === 'history' && (text === undefined || (value as { text: string }).text === text)) throw new DOMException('Fixture history write failed', 'QuotaExceededError')
            return key === undefined ? scope.__limidE2EOriginalHistoryPut!.call(this, value) : scope.__limidE2EOriginalHistoryPut!.call(this, value, key)
        }
    }, text)
}
async function restoreHistoryPut(worker: Worker) {
    await worker.evaluate(() => {
        const scope = globalThis as typeof globalThis & { __limidE2EOriginalHistoryPut?: typeof IDBObjectStore.prototype.put }
        if (scope.__limidE2EOriginalHistoryPut) IDBObjectStore.prototype.put = scope.__limidE2EOriginalHistoryPut
        delete scope.__limidE2EOriginalHistoryPut
    })
}

test.describe('persistent stars', () => {
    test('preserves stars and latest results through reopening, worker restart and cross-page changes', async ({ configureProvider, context, extensionId, serviceWorker, server }) => {
        await configureProvider({ apiKey: 'sk-limit', language: 'en', theme: 'light' })
        let page = await workspace(context, extensionId)
        await translate(page, 'Alpha starred passage.')
        await translate(page, 'Beta ordinary passage.')
        await showHistory(page)
        const star = page.getByRole('button', { name: 'Star Alpha starred passage.', exact: true })
        await star.focus()
        await page.keyboard.press('Space')
        await expect(page.getByRole('button', { name: 'Unstar Alpha starred passage.', exact: true })).toHaveAttribute('aria-pressed', 'true')
        const original = (await history(page, { limit: 1, query: 'Alpha' })).items[0]!
        expect(original.resultTruncated).toBe(true)
        await page.getByRole('checkbox', { name: 'Starred only', exact: true }).click()
        await expect(page.locator('.history-item')).toHaveCount(1)
        await page.close()
        page = await workspace(context, extensionId)
        await showHistory(page)
        expect((await history(page, { limit: 1, query: 'Alpha' })).items[0]).toMatchObject({ id: original.id, favorite: true })
        await stopExtensionWorker(context, serviceWorker, page)
        await page.reload()
        await expectFreshWorker(context, serviceWorker)
        await page.evaluate(async () => {
            const value = (await chrome.storage.local.get('settings')).settings as Settings
            value.providers[0]!.apiKey = 'sk-session'
            value.providers[0]!.models.push({ id: 'other-model', generationPreferences: { reasoning: { mode: 'provider-default' } } })
            value.revision += 1
            await chrome.storage.local.set({ settings: value })
        })
        await openTaskOptions(page)
        expect(await pageSelectOptions(page.getByLabel('Model', { exact: true }))).toHaveLength(2)
        await choosePageSelect(page.getByLabel('Model', { exact: true }), 'other-model')
        await translate(page, 'Alpha starred passage.')
        const latest = (await history(page, { limit: 1, query: 'Alpha' })).items[0]!
        expect(latest).toMatchObject({ id: original.id, createdAt: original.createdAt, favorite: true, resultTruncated: false, modelId: 'other-model' })
        expect(latest.result).not.toBe(original.result)
        await showHistory(page)
        const requests = server.requests.length
        await restoreSavedRecord(page.locator('.history-item').filter({ hasText: 'Alpha starred passage.' }))
        await expect(page.locator('.record-restore')).toHaveCount(0)
        await expect(page.locator('#workbench-input')).toHaveValue('Alpha starred passage.')
        expect(server.requests).toHaveLength(requests)
        expect(await stats(page)).toEqual({ count: 2, favoriteCount: 1 })
        await showHistory(page)
        await page.getByRole('checkbox', { name: 'Starred only', exact: true }).click()
        const second = await workspace(context, extensionId)
        await showHistory(second)
        const before = await page.evaluate(async () => (await chrome.storage.session.get('history.revision'))['history.revision'])
        await second.getByRole('button', { name: 'Star Beta ordinary passage.', exact: true }).click()
        // No focus/reload on the first page: this proves the real storage.onChanged notification.
        await expect(page.locator('.history-item')).toHaveCount(2)
        const after = await page.evaluate(async () => (await chrome.storage.session.get('history.revision'))['history.revision'])
        expect(typeof after).toBe('string')
        expect(after).not.toBe(before)
        await deleteSavedRecord(second.locator('.history-item').filter({ hasText: 'Beta ordinary passage.' }))
        await expect(page.locator('.history-item')).toHaveCount(1)
        await second.getByRole('searchbox', { name: 'Search history' }).fill('no match')
        await expect(second.locator('.history-item')).toHaveCount(0)
        await second.getByRole('button', { name: 'Clear all history', exact: true }).click()
        await second.getByRole('button', { name: 'Delete all entries', exact: true }).click()
        await expect(page.locator('.history-item')).toHaveCount(0)
        expect(await stats(page)).toEqual({ count: 0, favoriteCount: 0 })
    })


})

const appearances = [
    { language: 'en', fontSize: 'default', density: 'comfortable', accentColor: null, theme: 'light', width: 320 },
    { language: 'en', fontSize: 'default', density: 'comfortable', accentColor: null, theme: 'light', width: 1024 },
    { language: 'zh-CN', fontSize: 'default', density: 'comfortable', accentColor: null, theme: 'dark', width: 320 },
    { language: 'zh-CN', fontSize: 'default', density: 'comfortable', accentColor: null, theme: 'dark', width: 1024 },
] as const
for (const appearance of appearances) {
    test(`history layout ${appearance.language} ${appearance.theme} ${appearance.width}`, async ({ configureProvider, context, extensionId }, testInfo) => {
        const language = languages[appearance.language]
        await configureProvider({ apiKey: 'sk-layout', language: appearance.language, theme: appearance.theme })
        const setup = await options(context, extensionId, appearance.language)
        await importRows(setup, [entry(0, { favorite: true, providerName: 'Long provider ' + 'name '.repeat(12), modelId: 'https://example.com/models/' + 'long-model-name-'.repeat(9) }), entry(1), entry(2)])
        const page = await workspace(context, extensionId)
        await page.setViewportSize({ width: appearance.width, height: 800 })
        await showHistory(page, appearance.language)
        await expect(page.locator('html')).toHaveAttribute('data-theme', appearance.theme)
        await page.getByRole('button', { name: language.clear, exact: true }).click()
        await screenshot(page, testInfo, 'history-confirm.png')
        await page.getByRole('button', { name: language.keep, exact: true }).click()
        const filter = page.getByRole('checkbox', { name: language.favorites, exact: true })
        await filter.focus()
        await page.keyboard.press('Space')
        await expect(page.locator('.history-item')).toHaveCount(1)
        await screenshot(page, testInfo, 'history-starred.png')
        await page.locator('.history-star').focus()
        await page.keyboard.press('Space')
        await expect(page.locator('.history-item')).toHaveCount(0)
        await expect(filter).toBeFocused()
        await screenshot(page, testInfo, 'history-empty-stars.png')
        await page.getByRole('searchbox', { name: language.search }).fill('absent')
        await expect(page.locator('.empty-inline')).toHaveText(appearance.language === 'en' ? 'No entries match your search.' : '没有匹配的记录。')
        await screenshot(page, testInfo, 'history-no-matches.png')
    })

    test(`import capacity and partial batches ${appearance.language} ${appearance.theme} ${appearance.width}`, async ({ configureProvider, context, extensionId, serviceWorker }, testInfo) => {
        await configureProvider({ apiKey: 'sk-import', language: appearance.language, theme: appearance.theme })
        const page = await options(context, extensionId, appearance.language)
        await page.setViewportSize({ width: appearance.width, height: 800 })
        await retention100(page, appearance.language)
        await importRows(page, Array.from({ length: 80 }, (_, index) => entry(300 + index)))
        const settings = page.getByRole('region', { name: languages[appearance.language].settingsHistory })
        await settings.scrollIntoViewIfNeeded()
        await screenshot(page, testInfo, 'options-history.png')
        await failHistoryPut(serviceWorker, 'Fail this batch')
        try {
            const rows = Array.from({ length: 201 }, (_, index) => entry(index, { favorite: index < 100 || index === 200, ...(index === 200 ? { text: 'Fail this batch' } : {}) }))
            const word: VocabularyItemV1 = { schemaVersion: 1, id: 'never-imported', dedupeKey: 'f'.repeat(64), term: 'never', description: 'not run', sourceLanguage: 'auto', targetLanguage: 'zh-Hans', createdAt: 1, updatedAt: 2, reviewCount: 0 }
            await chooseAndImport(page, { ...envelope, history: rows, vocabulary: [word] }, appearance.language)
            const results = page.locator('[data-backup-history-result]')
            await expect(results).toContainText(appearance.language === 'en' ? 'Committed history batches: 100 added' : '已保存的历史批次：新增 100 条')
            await expect(results).toContainText(appearance.language === 'en' ? '100 history entries were not imported' : '100 条历史因容量不足未导入')
            await expect(results).toContainText(appearance.language === 'en' ? '80 unstarred history entries were removed' : '80 条未加星标的历史因保留目标被清理')
            await expect(results).toContainText(appearance.language === 'en' ? 'Later batches were not run' : '后续批次未执行')
            expect(await stats(page)).toEqual({ count: 100, favoriteCount: 100 })
            const words = await page.evaluate(async () => {
                const raw: unknown = await chrome.runtime.sendMessage({ version: 1, type: 'vocabulary.stats' })
                return raw as { payload: { count: number } }
            })
            expect(words.payload.count).toBe(0)
            await results.scrollIntoViewIfNeeded()
            await screenshot(page, testInfo, 'options-partial-import.png')
        } finally { await restoreHistoryPut(serviceWorker) }
    })
}

for (const variant of [{ language: 'en', fontSize: 'default', density: 'comfortable', accentColor: null, theme: 'light', layout: 'standard' }, { language: 'zh-CN', fontSize: 'default', density: 'comfortable', accentColor: null, theme: 'dark', layout: 'compact' }] as const) {
    test(`completed capacity warnings ${variant.layout} ${variant.language}`, async ({ configureProvider, context, extensionId, openFixturePage }, testInfo) => {
        const language = languages[variant.language]
        await configureProvider({ apiKey: 'sk-capacity', language: variant.language, theme: variant.theme, quickCard: { layout: variant.layout } })
        const setup = await options(context, extensionId, variant.language)
        await retention100(setup, variant.language)
        await importRows(setup, Array.from({ length: 100 }, (_, index) => entry(index, { favorite: true })))
        const page = await workspace(context, extensionId)
        await page.setViewportSize({ width: 320, height: 800 })
        await translate(page, 'A new result at full retention.')
        await expect(page.locator('.history-save-warning')).toContainText(variant.language === 'en' ? 'this result was not saved' : '这次结果没有保存')
        expect(await stats(page)).toEqual({ count: 100, favoriteCount: 100 })
        await page.locator('.history-save-warning').scrollIntoViewIfNeeded()
        await screenshot(page, testInfo, 'workbench-capacity.png')
        await translate(page, 'Archive passage 0.')
        await expect(page.locator('.history-save-warning')).toHaveCount(0)
        expect(await stats(page)).toEqual({ count: 100, favoriteCount: 100 })
        expect((await history(page, { limit: 1, query: 'Archive passage 0.' })).items[0]).toMatchObject({ id: 'h-0', favorite: true })
        const source = await openFixturePage()
        await resizeViewport(source, { width: 320, height: 800 })
        await source.addStyleTag({ content: 'body { padding: 16px; margin: 0; max-width: 100%; box-sizing: border-box; } input, textarea { max-width: 100%; box-sizing: border-box; }' })
        await source.locator('#para').evaluate((paragraph) => { paragraph.textContent = 'A short sentence.' })
        await selectElementText(source, '#para')
        expect(await source.evaluate(() => getSelection()?.toString())).toBe('A short sentence.')
        await trigger(source).click()
        await expect(card(source)).toHaveAttribute('data-status', 'completed')
        await expect(card(source).locator('.history-save-warning')).toBeVisible()
        await expect(card(source).locator('.ai-card__text')).toContainText('敏捷')
        await screenshot(source, testInfo, 'quick-capacity.png')
        if (variant.layout === 'standard') {
            await card(source).getByRole('button', { name: 'Copy', exact: true }).click()
            await expect(card(source).getByRole('button', { name: 'Copied', exact: true })).toBeVisible()
        }
        await page.getByRole('button', { name: language.history, exact: true }).click()
        await page.getByRole('checkbox', { name: language.favorites, exact: true }).click()
        await expect(page.locator('.history-item')).toHaveCount(30)
        const more = page.getByRole('button', { name: /^(Load more|加载更多)$/ })
        for (const count of [60, 90, 100]) {
            await more.click()
            await expect(page.locator('.history-item')).toHaveCount(count)
        }
        await expect(more).toHaveCount(0)
        const ids = await page.locator('[data-history-id]').evaluateAll((rows) => rows.map((row) => row.getAttribute('data-history-id')))
        expect(new Set(ids).size).toBe(100)
        expect(await stats(page)).toEqual({ count: 100, favoriteCount: 100 })
        await page.getByRole('searchbox', { name: language.search }).fill('Archive passage 1.')
        await expect(page.locator('.history-item')).toHaveCount(1)
        await page.locator('.history-star').click()
        expect(await stats(page)).toEqual({ count: 100, favoriteCount: 99 })
        await page.getByRole('button', { name: language.workspace, exact: true }).click()
        await translate(page, 'A result after freeing one ordinary slot.')
        await expect(page.locator('.history-save-warning')).toHaveCount(0)
        expect(await stats(page)).toEqual({ count: 100, favoriteCount: 99 })
        expect((await history(page, { limit: 1, query: 'Archive passage 1.' })).items).toEqual([])
        await translate(page, 'Archive passage 0.')
        await expect(page.locator('.history-save-warning')).toHaveCount(0)
        expect((await history(page, { limit: 1, query: 'Archive passage 0.' })).items[0]).toMatchObject({ id: 'h-0', favorite: true })
    })
}

test('starring and deleting a row added with Load more keep the list, its position and the focus', async ({ configureProvider, context, extensionId }) => {
    await configureProvider({ apiKey: 'sk-paging', language: 'en', theme: 'light' })
    await importRows(await options(context, extensionId), Array.from({ length: 95 }, (_, index) => entry(index)))
    const page = await workspace(context, extensionId)
    await page.setViewportSize({ width: 400, height: 800 })
    await showHistory(page)
    const rows = page.locator('.history-item')
    const panel = page.locator('.history-panel')
    await expect(rows).toHaveCount(30)
    await page.getByRole('button', { name: 'Load more', exact: true }).click()
    await expect(rows).toHaveCount(60)
    // One row in the middle of the second page, and the last one, right above the button that a refresh hides.
    for (const id of ['h-50', 'h-35']) {
        const row = page.locator(`[data-history-id="${id}"]`)
        const star = row.locator('.history-star')
        if (id === 'h-35') await page.locator('.record-scroll').evaluate((list) => { list.scrollTop = list.scrollHeight })
        else await row.evaluate((element) => { element.scrollIntoView({ block: 'center' }) })
        const before = (await row.boundingBox())!.y
        await star.click()
        await expect(star).toHaveAttribute('aria-pressed', 'true')
        await expect(panel).toHaveAttribute('aria-busy', 'false')
        await expect(star).toBeFocused()
        await expect(rows).toHaveCount(60)
        expect(Math.abs((await row.boundingBox())!.y - before)).toBeLessThanOrEqual(1)
    }
    await deleteSavedRecord(page.locator('[data-history-id="h-50"]'))
    await expect(page.locator('[data-history-id="h-50"]')).toHaveCount(0)
    await expect(panel).toHaveAttribute('aria-busy', 'false')
    await expect(rows).toHaveCount(60)
    await expect(page.locator('[data-history-id="h-49"] .record-disclosure')).toBeFocused()
    await expect(page.locator('[data-history-id="h-49"]')).toBeInViewport()
    await page.getByRole('button', { name: 'Load more', exact: true }).click()
    await expect(rows).toHaveCount(90)
    const ids = await rows.evaluateAll((elements) => elements.map((element) => element.getAttribute('data-history-id')))
    expect(ids).toEqual(Array.from({ length: 95 }, (_, index) => `h-${94 - index}`).filter((id) => id !== 'h-50').slice(0, 90))
})

test('enforces the real 5000-row native IndexedDB hard limit without losing stars', async ({ configureProvider, context, extensionId }) => {
    await configureProvider({ apiKey: 'sk-hard-limit', language: 'en', theme: 'light' })
    const setup = await options(context, extensionId)
    await setup.getByLabel('Automatic retention target', { exact: true }).fill('5000')
    await setup.getByRole('button', { name: 'Save changes', exact: true }).click()
    await expect(setup.getByRole('button', { name: 'Save changes', exact: true })).toBeDisabled()
    await stats(setup)
    await setup.evaluate(async (rows) => {
        const keyed = await Promise.all(rows.map(async (row) => {
            const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(['limid.history-key', 2, row.actionId, row.sourceLanguage, row.targetLanguage, row.text])))
            return { ...row, dedupeKey: [...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, '0')).join(''), favoriteKey: 1 }
        }))
        const request = indexedDB.open('limid', 3)
        const db = await new Promise<IDBDatabase>((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error ?? new Error('Hard-limit fixture could not open the database')) })
        const transaction = db.transaction('history', 'readwrite')
        const done = new Promise<void>((resolve, reject) => { transaction.oncomplete = () => resolve(); transaction.onabort = () => reject(transaction.error ?? new Error('Hard-limit fixture aborted')) })
        for (const row of keyed) transaction.objectStore('history').put(row)
        await done
        db.close()
    }, Array.from({ length: 5000 }, (_, index) => entry(index, { favorite: true })))
    expect(await stats(setup)).toEqual({ count: 5000, favoriteCount: 5000 })
    const page = await workspace(context, extensionId)
    await translate(page, 'A new passage at the hard limit.')
    await expect(page.locator('.history-save-warning')).toContainText('this result was not saved')
    const result = await importRows(setup, [entry(5001, { favorite: true }), entry(5002), entry(0, { favorite: false, updatedAt: Date.now(), result: 'Existing star updated at the hard limit.' })])
    expect(result).toEqual({ added: 0, updated: 1, skipped: 0, overflow: 2, pruned: 0 })
    expect(await stats(setup)).toEqual({ count: 5000, favoriteCount: 5000 })
    expect((await history(setup, { limit: 1, query: 'Archive passage 0.' })).items[0]).toMatchObject({ id: 'h-0', favorite: true, result: 'Existing star updated at the hard limit.' })
    await page.evaluate(async () => { await chrome.runtime.sendMessage({ version: 1, type: 'history.favorite.set', id: 'h-0', favorite: false }) })
    expect(await stats(page)).toEqual({ count: 5000, favoriteCount: 4999 })
    await translate(page, 'A normal result after freeing a hard-limit slot.')
    await expect(page.locator('.history-save-warning')).toHaveCount(0)
    expect(await stats(page)).toEqual({ count: 5000, favoriteCount: 4999 })
    expect((await history(page, { limit: 1, query: 'A normal result after freeing' })).items).toHaveLength(1)
})

test('storage failure leaves a usable completed result and no saved record', async ({ configureProvider, context, extensionId, serviceWorker }, testInfo) => {
    await configureProvider({ apiKey: 'sk-storage', language: 'en', theme: 'light' })
    const page = await workspace(context, extensionId)
    await page.setViewportSize({ width: 320, height: 800 })
    await failHistoryPut(serviceWorker)
    try {
        await translate(page, 'A completed result with a failed history save.')
        await expect(page.locator('.history-save-warning')).toContainText('Translation completed, but saving it to history failed.')
        await expect(page.locator('.translation-result')).toContainText('敏捷')
        expect(await stats(page)).toEqual({ count: 0, favoriteCount: 0 })
        await expect(page.getByText('Saved to history', { exact: true })).toHaveCount(0)
        await page.locator('.history-save-warning').scrollIntoViewIfNeeded()
        await screenshot(page, testInfo, 'workbench-storage-failed.png')
        await page.getByRole('button', { name: 'Clear input', exact: true }).click()
        await expect(page.locator('.history-save-warning')).toHaveCount(0)
    } finally { await restoreHistoryPut(serviceWorker) }
})

test('downloads all history with stars and truncation, restores it, and unions stars with old and newer unstarred files', async ({ configureProvider, context, extensionId, server }) => {
    await configureProvider({ apiKey: 'sk-limit', language: 'en', theme: 'light' })
    const page = await workspace(context, extensionId)
    await translate(page, 'Starred backup passage.')
    await translate(page, 'Ordinary backup passage.')
    await showHistory(page)
    await page.getByRole('button', { name: 'Star Starred backup passage.', exact: true }).click()
    await page.getByRole('checkbox', { name: 'Starred only', exact: true }).click()
    await page.getByRole('searchbox', { name: 'Search history' }).fill('absent')
    await expect(page.locator('.history-item')).toHaveCount(0)
    const setup = await options(context, extensionId)
    await chooseGeneralGroup(setup, 'data')
    const [download] = await Promise.all([setup.waitForEvent('download'), setup.getByRole('button', { name: 'Export backup', exact: true }).click()])
    const exportedText = readFileSync(await download.path(), 'utf8')
    const file = JSON.parse(exportedText) as BackupFileV1
    expect(file.history).toHaveLength(2)
    expect(file.history?.find((item) => item.text === 'Starred backup passage.')).toMatchObject({ favorite: true, resultTruncated: true })
    expect(file.history?.find((item) => item.text === 'Ordinary backup passage.')).toMatchObject({ favorite: false })
    expect(exportedText).not.toContain('favoriteKey')
    await chooseGeneralGroup(setup, 'learning')
    await setup.getByRole('button', { name: 'Clear history', exact: true }).click()
    await setup.getByRole('button', { name: 'Delete all entries', exact: true }).click()
    expect(await stats(setup)).toEqual({ count: 0, favoriteCount: 0 })
    await chooseAndImport(setup, await download.path(), 'en', true)
    await expect(setup.locator('[data-backup-history-result]')).toContainText('2 added, 0 updated, 0 skipped')
    await chooseAndImport(setup, await download.path(), 'en', true)
    await expect(setup.locator('[data-backup-history-result]')).toContainText('0 added, 0 updated, 2 skipped')
    const star = file.history!.find((item) => item.favorite)!
    await chooseAndImport(setup, { ...envelope, history: [{ ...star, favorite: false, updatedAt: star.updatedAt + 1, result: 'Newer file result', resultTruncated: false }] })
    await expect(setup.locator('[data-backup-history-result]')).toContainText('0 added, 1 updated')
    const { favorite: _favorite, ...missing } = star
    const invalidFile = { ...envelope, history: [missing] }
    await chooseGeneralGroup(setup, 'data')
    await chooseBackupFile(setup.locator('[data-backup-segment="import"] input[type="file"]'), { name: 'invalid-current-history.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(invalidFile)) })
    await expect(setup.locator('[data-backup-segment="import"] [role="alert"]')).toBeVisible()
    await expect(setup.locator('[data-backup-summary]')).toHaveCount(0)
    expect((await history(setup, { limit: 1, filter: 'favorites' })).items[0]).toMatchObject({ id: star.id, favorite: true, result: 'Newer file result', resultTruncated: false })
    await page.reload()
    await showHistory(page)
    expect(await stats(page)).toEqual({ count: 2, favoriteCount: 1 })
    expect(server.requests).toHaveLength(2)
})
