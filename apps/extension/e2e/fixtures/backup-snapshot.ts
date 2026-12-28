import { historyItemV1Schema, vocabularyItemV1Schema, type HistoryItemV1, type VocabularyItemV1 } from '@limid/contracts'
import { readBackup, type BackupFileV1 } from '@limid/contracts/backup'
import { backupSnapshotResponseSchema, type BackupSnapshotSelection } from '@limid/contracts/backup-snapshot'
import type { BrowserContext, Download, Locator, Page, TestInfo, Worker } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { expect } from './extension'
import { openGeneralGroup } from './options-navigation'

export type BackupLocale = 'en' | 'zh-CN'
const names = { en: { general: 'General', settings: 'Settings', history: 'History', vocabulary: 'Vocabulary' },
    'zh-CN': { general: '常规', settings: '设置', history: '历史记录', vocabulary: '生词本' } }
export const exportSegment = (page: Page) => page.locator('[data-backup-segment="export"]')
export const exportButton = (page: Page) => exportSegment(page).getByRole('button', { name: /^(Export backup|导出备份)$/ })
export const blockBox = (page: Page, block: 'settings' | 'history' | 'vocabulary', locale: BackupLocale = 'en') => exportSegment(page).getByRole('checkbox', { name: new RegExp(`^${names[locale][block]}( ·|$)`) })
export const BACKUP_PASSPHRASE = 'correct horse'
/** Keys leave the browser only encrypted, so exporting them needs a passphrase typed twice. */
export async function includeKeys(section: Locator) {
    await section.getByRole('checkbox', { name: 'Include API keys', exact: true }).check()
    await section.getByLabel('Passphrase', { exact: true }).fill(BACKUP_PASSPHRASE)
    await section.getByLabel('Repeat passphrase', { exact: true }).fill(BACKUP_PASSPHRASE)
}
export async function unlockKeys(section: Locator, passphrase = BACKUP_PASSPHRASE) {
    const field = section.getByLabel('Passphrase of this backup')
    await field.fill(passphrase)
    await field.press('Enter')
}
export async function openBackup(context: BrowserContext, extensionId: string, locale: BackupLocale = 'en') {
    const page = await context.newPage()
    await page.goto(`chrome-extension://${extensionId}/options.html`)
    await openGeneralGroup(page, 'data')
    await expect(exportButton(page)).toBeVisible()
    await expect(blockBox(page, 'history', locale)).not.toHaveAccessibleName(/count unknown|条数未知/)
    return page
}
export async function parseDownload(download: Download): Promise<{ file: BackupFileV1; bytes: number; text: string }> {
    const buffer = readFileSync(await download.path())
    const text = buffer.toString('utf8')
    const parsed = readBackup(JSON.parse(text))
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) throw new Error('Downloaded backup failed the actual V1 schema')
    expect(buffer.byteLength).toBeLessThanOrEqual(67_108_864)
    return { file: parsed.file, bytes: buffer.byteLength, text }
}
export async function downloadBackup(page: Page, options?: { timeout: number }) {
    const [download] = await Promise.all([page.waitForEvent('download', options), exportButton(page).click()])
    await expect(exportSegment(page).locator('[data-backup-status]')).toHaveText(/^(Backup download started\.|已开始下载备份。)$/)
    return parseDownload(download)
}
interface ReplyControl {
    hold(type: 'create' | 'page', offset?: number): void
    resume(): void
    waiting?: { type: string; offset?: number }
    events: string[]
}
type TestGlobal = typeof globalThis & { __limidE2E: { backupReplies: ReplyControl } }
export async function holdReply(worker: Worker, type: 'create' | 'page', offset?: number) {
    await worker.evaluate(({ type, offset }) => { (globalThis as TestGlobal).__limidE2E.backupReplies.hold(type, offset) }, { type, offset })
}
export async function waitHeld(worker: Worker, type: 'create' | 'page') {
    await expect.poll(() => worker.evaluate(() => (globalThis as TestGlobal).__limidE2E.backupReplies.waiting?.type)).toBe(`backup.snapshot.${type}`)
}
export async function resumeReply(worker: Worker) { await worker.evaluate(() => { (globalThis as TestGlobal).__limidE2E.backupReplies.resume() }) }
export async function snapshotEvents(worker: Worker) { return worker.evaluate(() => (globalThis as TestGlobal).__limidE2E.backupReplies.events) }

export async function createSnapshot(page: Page, selection: BackupSnapshotSelection = { history: true, vocabulary: true }) {
    const raw: unknown = await page.evaluate((payload) => chrome.runtime.sendMessage({ version: 1, type: 'backup.snapshot.create', payload }), selection)
    const parsed = backupSnapshotResponseSchema.parse(raw)
    if (parsed.type !== 'backup.snapshot.created') throw new Error('Snapshot was not created')
    return parsed.payload
}
export async function snapshotPage(page: Page, token: string, block: 'history' | 'vocabulary', offset = 0) {
    const raw: unknown = await page.evaluate((payload) => chrome.runtime.sendMessage({ version: 1, type: 'backup.snapshot.page', payload }), { token, block, offset })
    return backupSnapshotResponseSchema.parse(raw)
}
export async function releaseSnapshot(page: Page, token: string) {
    await page.evaluate((payload) => chrome.runtime.sendMessage({ version: 1, type: 'backup.snapshot.release', payload }), { token })
}

/** Real keys and native v3 stores; large results are generated inside the Worker, never sent as a giant fixture message. */
export async function seedNative(worker: Worker, options: { history?: number; vocabulary?: number; resultChars?: number; resultKind?: 'cjk' | 'control'; favorites?: boolean; future?: boolean } = {}) {
    return worker.evaluate(async (options) => {
        const key = async (text: string) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))].map((value) => value.toString(16).padStart(2, '0')).join('')
        const result = options.resultChars ? (options.resultKind === 'control' ? '\0' : '汉').repeat(options.resultChars) : 'Stored result.'
        const history = await Promise.all(Array.from({ length: options.history ?? 0 }, async (_, index) => {
            const digits = String(index)
            const text = options.resultKind === 'control' ? `${'\0'.repeat(20_000 - digits.length)}${digits}` : `Seed passage ${index}.`
            const favorite = options.favorites ?? index % 2 === 0
            return { outputRenderingFormat: 'inherit' as const, schemaVersion: 1, id: `seed-h${index}`, dedupeKey: await key(JSON.stringify(['limid.history-key', 2, 'translate', 'auto', 'zh-Hans', text])), createdAt: 1,
                updatedAt: options.future ? Date.now() + (index === 0 ? 1_000_000 : 60_000 - index) : 100_000 - index,
                text, result, sourceLanguage: 'auto', targetLanguage: 'zh-Hans', actionId: 'translate', actionName: 'Translate', providerId: 'e2e', providerName: 'E2E provider', modelId: 'gpt-4o-mini',
                surface: 'workbench', usage: { inputTokens: index, outputTokens: 3 }, resultTruncated: index % 2 === 0,
                favorite, favoriteKey: favorite ? 1 : 0, privateFixture: 'strip' }
        }))
        const vocabulary = await Promise.all(Array.from({ length: options.vocabulary ?? 0 }, async (_, index) => {
            const term = `seed term ${index}`
            return { schemaVersion: 1, id: `seed-v${index}`, dedupeKey: await key(JSON.stringify(['limid.vocabulary-key', 2, 'en', term])), term, description: `Stored definition ${index}.`,
                sourceLanguage: 'en', targetLanguage: 'zh-Hans', createdAt: 1, updatedAt: options.future ? Date.now() + 60_000 - index : 100_000 - index, reviewCount: index % 7, privateFixture: 'strip' }
        }))
        const request = indexedDB.open('limid', 3)
        const db = await new Promise<IDBDatabase>((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error ?? new Error('Native seed open failed')) })
        if (db.version !== 3 || !db.objectStoreNames.contains('history') || !db.objectStoreNames.contains('vocabulary')) throw new Error('The actual Worker database was not initialized')
        const transaction = db.transaction(['history', 'vocabulary'], 'readwrite')
        const done = new Promise<void>((resolve, reject) => { transaction.oncomplete = () => resolve(); transaction.onabort = () => reject(transaction.error ?? new Error('Native seed failed')) })
        for (const row of history) transaction.objectStore('history').put(row)
        for (const row of vocabulary) transaction.objectStore('vocabulary').put(row)
        await done
        db.close()
        return { history: history.length, vocabulary: vocabulary.length }
    }, options)
}
export async function nativeCounts(worker: Worker) {
    return worker.evaluate(async () => {
        const request = indexedDB.open('limid', 3)
        const db = await new Promise<IDBDatabase>((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error ?? new Error('Count open failed')) })
        const transaction = db.transaction(['history', 'vocabulary'], 'readonly')
        const count = (name: string) => new Promise<number>((resolve, reject) => { const read = transaction.objectStore(name).count(); read.onsuccess = () => resolve(read.result); read.onerror = () => reject(read.error ?? new Error('Count failed')) })
        const [history, vocabulary] = await Promise.all([count('history'), count('vocabulary')])
        db.close()
        return { history, vocabulary }
    })
}
export async function nativePublicRows(worker: Worker): Promise<{ history: HistoryItemV1[]; vocabulary: VocabularyItemV1[] }> {
    const raw = await worker.evaluate(async () => {
        const request = indexedDB.open('limid', 3)
        const db = await new Promise<IDBDatabase>((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error ?? new Error('Read open failed')) })
        const transaction = db.transaction(['history', 'vocabulary'], 'readonly')
        const read = (name: string) => new Promise<unknown[]>((resolve, reject) => { const request = transaction.objectStore(name).getAll(); request.onsuccess = () => resolve(request.result as unknown[]); request.onerror = () => reject(request.error ?? new Error('Read failed')) })
        const [history, vocabulary] = await Promise.all([read('history'), read('vocabulary')])
        db.close()
        return { history, vocabulary }
    })
    const order = (a: { id: string; updatedAt: number }, b: { id: string; updatedAt: number }) => b.updatedAt - a.updatedAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0)
    return { history: raw.history.map((row) => historyItemV1Schema.parse(row)).sort(order),
        vocabulary: raw.vocabulary.map((row) => vocabularyItemV1Schema.parse(row)).sort(order) }
}
export async function screenshotBackup(page: Page, info: TestInfo, name: string) {
    await exportSegment(page).scrollIntoViewIfNeeded()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await page.screenshot({ path: info.outputPath(name) })
}
