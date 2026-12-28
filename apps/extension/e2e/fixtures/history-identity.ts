import { chooseBackupFile } from './page-controls'
import { historyItemV1Schema, historyResponseSchema, translationWorkerMessageV1Schema, type HistoryItemV1, type TranslationStartMessageV1 } from '@limid/contracts'
import { historyImportResponseSchema, type BackupFileV1 } from '@limid/contracts/backup'
import { chromium, type BrowserContext, type Page, type Worker } from '@playwright/test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve, sep } from 'node:path'
import { agreeOnInstall } from './consent'
import { expect } from './extension'
import { NUL_A, NUL_B } from './history-identity-data'

/** Native seed in this test's isolated Profile. add() and preflight reject all id/key collisions. */
export async function seedHistoryIdentities(worker: Worker, rows: HistoryItemV1[], requireEmpty = true) {
    const items = rows.map((row) => historyItemV1Schema.parse(row))
    await worker.evaluate(async ({ items, requireEmpty }) => {
        const opening = indexedDB.open('limid', 3)
        const db = await new Promise<IDBDatabase>((resolve, reject) => { opening.onsuccess = () => resolve(opening.result); opening.onerror = () => reject(opening.error ?? new Error('Seed open failed')) })
        const transaction = db.transaction(['history', 'vocabulary'], 'readwrite')
        const done = new Promise<void>((resolve, reject) => { transaction.oncomplete = () => resolve(); transaction.onabort = () => reject(transaction.error ?? new Error('Seed aborted')) })
        void done.catch(() => undefined)
        const read = <T>(request: IDBRequest<T>) => new Promise<T>((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error ?? new Error('Seed request failed')) })
        try {
            const store = transaction.objectStore('history')
            const counts = await Promise.all([read(store.count()), read(transaction.objectStore('vocabulary').count())])
            if (requireEmpty && counts.some((count) => count !== 0)) throw new Error('Refusing to seed a nonempty Profile')
            const occupied = await Promise.all(items.flatMap((item) => [read(store.getKey(item.id)), read(store.index('dedupeKey').getKey(item.dedupeKey))]))
            if (occupied.some((key) => key !== undefined)) throw new Error('Refusing to overwrite an id or key')
            for (const item of items) store.add({ ...item, favoriteKey: item.favorite ? 1 : 0 })
            await done
        } catch (error) {
            try { transaction.abort() } catch { /* Already finished. */ }
            await done.catch(() => undefined)
            throw error
        } finally { db.close() }
    }, { items, requireEmpty })
}

export async function storedHistory(worker: Worker): Promise<unknown[]> {
    return worker.evaluate(async () => {
        const opening = indexedDB.open('limid', 3)
        const db = await new Promise<IDBDatabase>((resolve, reject) => { opening.onsuccess = () => resolve(opening.result); opening.onerror = () => reject(opening.error ?? new Error('Read open failed')) })
        const transaction = db.transaction('history', 'readonly')
        const done = new Promise<void>((resolve, reject) => { transaction.oncomplete = () => resolve(); transaction.onabort = () => reject(transaction.error ?? new Error('Read aborted')) })
        const read = transaction.objectStore('history').getAll()
        const rows = await new Promise<unknown[]>((resolve, reject) => { read.onsuccess = () => resolve(read.result as unknown[]); read.onerror = () => reject(read.error ?? new Error('Read failed')) })
        await done
        db.close()
        return rows
    })
}
export async function listHistory(page: Page) {
    const response = historyResponseSchema.parse(await page.evaluate(() => chrome.runtime.sendMessage({ version: 1, type: 'history.list', payload: { limit: 100 } })))
    if (response.type !== 'history.page') throw new Error('Expected a history page')
    return response.payload.items
}
export async function importHistory(page: Page, items: HistoryItemV1[]) {
    const response = historyImportResponseSchema.parse(await page.evaluate((items) => chrome.runtime.sendMessage({ version: 1, type: 'history.import', payload: { items } }), items))
    return response
}
export async function chooseHistoryFile(page: Page, file: BackupFileV1) {
    await chooseBackupFile(page.locator('[data-backup-segment="import"] input[type="file"]'), { name: 'history-current-fixture.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(file)) })
    const summary = page.locator('[data-backup-summary]')
    await expect(summary).toBeVisible()
    await summary.getByRole('button', { name: /^(Import|导入)$/, exact: true }).click()
    await summary.getByRole('button', { name: /^(Import now|立即导入)$/, exact: true }).click()
}
export async function configureNulActions(page: Page) {
    await page.evaluate(async (identities) => {
        const value = await chrome.storage.local.get('settings')
        const settings = value.settings as { actions: unknown[]; providers: { models: unknown[] }[] }
        settings.actions.push(...identities.map((item) => ({ outputRenderingFormat: 'inherit' as const, id: item.actionId, name: item.actionName, kind: 'custom', systemTemplate: 'Translate into {{target}}.', userTemplate: '{{text}}', overrides: [] })))
        settings.providers[0]!.models.push({ id: 'other-model', generationPreferences: { reasoning: { mode: 'provider-default' } } })
        await chrome.storage.local.set({ settings })
    }, [NUL_A, NUL_B])
}

/** Existing production Port protocol: raw strings never pass through HTML attribute normalization. */
export async function translateIdentity(page: Page, payload: TranslationStartMessageV1['payload']) {
    const response: unknown = await page.evaluate((payload) => new Promise((resolve, reject) => {
        const port = chrome.runtime.connect({ name: 'translation.v1' })
        const timeout = setTimeout(() => { port.disconnect(); reject(new Error('Translation fixture timed out')) }, 30_000)
        port.onMessage.addListener((raw: unknown) => {
            const message = raw as { type?: string }
            if (message.type === 'translation.completed' || message.type === 'translation.failed' || message.type === 'translation.cancelled') {
                clearTimeout(timeout)
                resolve(raw)
                port.disconnect()
            }
        })
        port.postMessage({ version: 1, type: 'translation.start', requestId: crypto.randomUUID(), payload })
    }), payload)
    return translationWorkerMessageV1Schema.parse(response)
}

/** A genuinely separate native database, with guarded temporary Profile cleanup. */
/** Starts a browser with the E2E build in this profile directory. */
export function openProfile(profile: string): Promise<BrowserContext> {
    const extensionDir = resolve(import.meta.dirname, '../../.output/chrome-mv3-e2e')
    return chromium.launchPersistentContext(profile, { channel: 'chromium', headless: true,
        args: [`--disable-extensions-except=${extensionDir}`, `--load-extension=${extensionDir}`] })
}

export async function inFreshProfile<T>(operation: (context: BrowserContext, extensionId: string, worker: Worker) => Promise<T>): Promise<T> {
    const profile = mkdtempSync(join(tmpdir(), 'limid-e2e-'))
    const target = resolve(profile)
    if (!target.startsWith(resolve(tmpdir()) + sep) || !basename(target).startsWith('limid-e2e-')) throw new Error('Unexpected Profile cleanup path')
    const context = await openProfile(profile)
    try {
        const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker')
        await agreeOnInstall(context)
        return await operation(context, worker.url().split('/')[2]!, worker)
    } finally {
        await context.close()
        rmSync(target, { recursive: true, force: true })
    }
}
