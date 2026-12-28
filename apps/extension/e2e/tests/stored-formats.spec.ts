import type { HistoryItemV1, Settings, VocabularyItemV1 } from '@limid/contracts'
import type { StoredSync } from '@limid/contracts/sync'
import type { Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { upgradeDatabase, type DatabaseStep } from '../../src/platform/chrome/storage/indexeddb-database'
import { blockBox, openBackup } from '../fixtures/backup-snapshot'
import { expect, expectFreshWorker, stopExtensionWorker } from '../fixtures/extension'
import { chooseSettingsDestination } from '../fixtures/options-navigation'
import { syncNow, syncSegment, test } from '../fixtures/webdav-server'

/** The formats of the first published version. */
const sample = <T>(name: string): T[] => JSON.parse(readFileSync(new URL(`../../../../packages/contracts/samples/${name}.json`, import.meta.url), 'utf8')) as T[]
const NOTICE = 'This address uses plain http. Your password and the synced data travel unencrypted on your local network.'

test('opens everything the first published version stored', async ({ context, extensionId, serviceWorker, webdav }) => {
    const settings = sample<Settings>('settings-3')[0]!, history = sample<HistoryItemV1>('history-1'), vocabulary = sample<VocabularyItemV1>('vocabulary-1')
    const sync: StoredSync = { ...sample<StoredSync>('sync-1')[0]!, url: webdav.address }
    const first = await context.newPage()
    await first.goto(`chrome-extension://${extensionId}/sidepanel.html`)
    // Written out as that version created it: this copy must never follow the current code.
    await first.evaluate(async ({ settings, sync, history, vocabulary }) => {
        await new Promise<void>((resolve, reject) => {
            const request = indexedDB.deleteDatabase('limid')
            request.onsuccess = () => resolve()
            request.onerror = () => reject(request.error ?? new Error('Not deleted'))
        })
        await new Promise<void>((resolve, reject) => {
            const request = indexedDB.open('limid', 3)
            request.onupgradeneeded = () => {
                const items = request.result.createObjectStore('history', { keyPath: 'id' })
                items.createIndex('updatedAt_id', ['updatedAt', 'id'])
                items.createIndex('dedupeKey', 'dedupeKey', { unique: true })
                items.createIndex('favorite_updatedAt_id', ['favoriteKey', 'updatedAt', 'id'])
                const words = request.result.createObjectStore('vocabulary', { keyPath: 'id' })
                words.createIndex('updatedAt_id', ['updatedAt', 'id'])
                words.createIndex('dedupeKey', 'dedupeKey', { unique: true })
                for (const item of history) items.add({ ...item, favoriteKey: item.favorite ? 1 : 0 })
                for (const item of vocabulary) words.add(item)
            }
            request.onsuccess = () => { request.result.close(); resolve() }
            request.onerror = () => reject(request.error ?? new Error('Not created'))
        })
        await chrome.storage.local.set({ settings: { ...settings, appearance: { ...settings.appearance, language: 'en' } }, sync })
    }, { settings, sync, history, vocabulary })
    await first.close()
    await stopExtensionWorker(context, serviceWorker, first)

    const page = await openBackup(context, extensionId)
    await expectFreshWorker(context, serviceWorker)
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await expect(blockBox(page, 'history')).toHaveAccessibleName('History · 2 entries')
    await expect(blockBox(page, 'vocabulary')).toHaveAccessibleName('Vocabulary · 1 entry')
    await expect(syncSegment(page).locator('.sync-connection')).toHaveText(`${webdav.address} · me`)
    await expect(syncNow(page)).toBeEnabled()

    const ask = (type: string): Promise<{ payload: { items: unknown[] } }> => page.evaluate((type) => chrome.runtime.sendMessage({ version: 1, type, payload: { limit: 10 } }), type)
    expect((await ask('history.list')).payload.items).toEqual([history[1], history[0]])
    expect((await ask('vocabulary.list')).payload.items).toEqual(vocabulary)
    expect(await page.evaluate(() => chrome.storage.local.get(['settings', 'sync']))).toEqual({ settings: { ...settings, appearance: { ...settings.appearance, language: 'en' } }, sync })
})

/** When the transaction of an upgrade ends is for the browser to say, so the function itself runs in one here. */
test('an upgrade waits for every step, or leaves the database as it was', async ({ openFixturePage }) => {
    const page = await openFixturePage()
    await page.addScriptTag({ content: `globalThis.upgradeDatabase = ${upgradeDatabase.toString()}` })
    const run = (page: Page, last: 'works' | 'throws' | 'refused') => page.evaluate(async (last) => {
        const upgrade = (globalThis as unknown as { upgradeDatabase: typeof upgradeDatabase }).upgradeDatabase
        const answer = <T>(request: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
            request.onsuccess = () => resolve(request.result)
            request.onerror = () => reject(request.error ?? new Error('Failed'))
        })
        const failures: string[] = []
        const open = (version: number, steps: Record<number, DatabaseStep>): Promise<IDBDatabase> => {
            const request = indexedDB.open(`upgrade-${last}`, version)
            request.onupgradeneeded = (event) => {
                void upgrade(request, event, {
                    version, steps, onFailed: (error) => failures.push((error as Error).name),
                    create: (db) => {
                        const rows = db.createObjectStore('rows', { keyPath: 'id' })
                        for (let id = 0; id < 5000; id++) rows.add({ id, word: `word ${id}` })
                    },
                })
            }
            return answer(request)
        }
        const rename = async (from: string, to: string, transaction: IDBTransaction): Promise<void> => {
            const rows = transaction.objectStore('rows')
            for (const { id, [from]: value } of await answer(rows.getAll() as IDBRequest<Record<string, unknown>[]>)) await answer(rows.put({ id, [to]: value }))
        }
        ;(await open(1, {})).close()
        const opened = await open(3, {
            1: (_db, transaction) => rename('word', 'term', transaction),
            2: async (db, transaction) => {
                await rename('term', 'text', transaction)
                db.createObjectStore('added')
                if (last === 'throws') throw new TypeError('A mistake in the step')
                if (last === 'refused') await answer(transaction.objectStore('rows').add({ id: 1 }))
            },
        }).then((db) => { db.close(); return 'opened' }, (error: unknown) => (error as Error).name)
        const db = await answer(indexedDB.open(`upgrade-${last}`))
        const rows = await answer(db.transaction('rows').objectStore('rows').getAll() as IDBRequest<object[]>)
        const result = { opened, failures, version: db.version, stores: [...db.objectStoreNames], count: rows.length, last: rows.at(-1) }
        db.close()
        return result
    }, last)

    expect(await run(page, 'works')).toEqual({ opened: 'opened', failures: [], version: 3, stores: ['added', 'rows'], count: 5000, last: { id: 4999, text: 'word 4999' } })
    const before = { version: 1, stores: ['rows'], count: 5000, last: { id: 4999, word: 'word 4999' } }
    expect(await run(page, 'throws')).toEqual({ opened: 'AbortError', failures: ['TypeError'], ...before })
    expect(await run(page, 'refused')).toEqual({ opened: 'AbortError', failures: ['ConstraintError'], ...before })
})

test('says that a sync address of the local network without https is not encrypted', async ({ configureProvider, context, extensionId }) => {
    await configureProvider({ apiKey: 'sk-ok', language: 'en' })
    const page = await openBackup(context, extensionId), segment = syncSegment(page), notice = segment.getByRole('note')
    await segment.getByRole('button', { name: 'Set up sync', exact: true }).click()
    const address = segment.getByLabel('WebDAV address', { exact: true })
    await address.fill('http://127.0.0.1:8080/dav')
    await expect(notice).toHaveCount(0)
    await address.fill('http://nas.internal/dav')
    await expect(notice).toHaveText(NOTICE)
    await address.fill('https://nas.internal/dav')
    await expect(notice).toHaveCount(0)
    await page.evaluate((sync) => chrome.storage.local.set({ sync }), { ...sample<StoredSync>('sync-1')[0]!, url: 'http://nas.internal/dav' })
    await page.reload()
    await chooseSettingsDestination(page, 'data')
    await expect(segment.locator('.sync-connection')).toHaveText('http://nas.internal/dav · me')
    await expect(notice).toHaveText(NOTICE)
})
