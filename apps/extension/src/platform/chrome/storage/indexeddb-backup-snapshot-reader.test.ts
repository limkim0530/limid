import 'fake-indexeddb/auto'
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MAX_BACKUP_FILE_BYTES } from '@limid/contracts/backup-limits'
import { BACKUP_PARTS } from '../../../background/load-backup-runtime'
import { backupHistory, backupVocabulary } from '../../../test-utils/backup'
import { createIndexedDbBackupSnapshotReader } from './indexeddb-backup-snapshot-reader'
import { completion, createDatabaseConnection, HISTORY_STORE, promisify, VOCABULARY_STORE } from './indexeddb-database'

import { toStoredHistoryItem } from './stored-history-item'

afterEach(() => vi.restoreAllMocks())
const storedHistory = (index: number, overrides: Parameters<typeof backupHistory>[1] = {}) => toStoredHistoryItem(backupHistory(index, overrides))
async function setup(history: unknown[] = [], vocabulary: unknown[] = []) {
    const connection = createDatabaseConnection({ indexedDB: new IDBFactory() })
    const db = await connection.open()
    const transaction = db.transaction([HISTORY_STORE, VOCABULARY_STORE], 'readwrite')
    const done = completion(transaction)
    for (const item of history) transaction.objectStore(HISTORY_STORE).put(item)
    for (const item of vocabulary) transaction.objectStore(VOCABULARY_STORE).put(item)
    await done
    return { db, connection, reader: createIndexedDbBackupSnapshotReader(connection, BACKUP_PARTS) }
}
const selection = { history: true, vocabulary: true }
describe('completed database backup capture', () => {
    it('uses one readonly transaction for all counts and primary cursors, preserves public fields and deterministic ordering', async () => {
        const original = { ...storedHistory(1, { updatedAt: 5, usage: { outputTokens: 3 }, resultTruncated: false }), private: 'omitted' }
        const { db, reader } = await setup([original, storedHistory(2, { updatedAt: 5, favorite: true })], [{ ...backupVocabulary(1, { reviewCount: 9 }), private: 'omitted' }])
        const transaction = vi.spyOn(db, 'transaction')
        const captured = await reader.capture(selection)
        expect(transaction).toHaveBeenCalledTimes(1)
        expect(transaction).toHaveBeenCalledWith(['history', 'vocabulary'], 'readonly')
        expect(captured.history?.map((row) => row.id)).toEqual(['h2', 'h1'])
        expect(JSON.parse(captured.history?.[1]?.json ?? '{}')).toEqual(backupHistory(1, { updatedAt: 5, usage: { outputTokens: 3 }, resultTruncated: false }))
        expect(JSON.parse(captured.vocabulary?.[0]?.json ?? '{}')).toEqual(backupVocabulary(1, { reviewCount: 9 }))
        expect(Object.isFrozen(captured.history)).toBe(true)
        expect(Object.isFrozen(captured.history?.[0])).toBe(true)
        expect(await promisify(db.transaction(HISTORY_STORE).objectStore(HISTORY_STORE).get('h1'))).toEqual(original)
        expect(db.version).toBe(3)
    })
    it.each([['history', 5000], ['vocabulary', 10_000]] as const)('captures the full production %s capacity %s and rejects one more without pruning', async (block, max) => {
        const values = Array.from({ length: max }, (_, index) => block === 'history' ? storedHistory(index, { favorite: true }) : backupVocabulary(index))
        const { db, reader } = await setup(block === 'history' ? values : [], block === 'vocabulary' ? values : [])
        expect((await reader.capture({ history: block === 'history', vocabulary: block === 'vocabulary' }))[block]).toHaveLength(max)
        const write = db.transaction(block, 'readwrite')
        const done = completion(write)
        write.objectStore(block).put(block === 'history' ? storedHistory(max, { favorite: true }) : backupVocabulary(max))
        await done
        await expect(reader.capture(selection)).rejects.toMatchObject({ reason: 'backup-too-large' })
        expect(await promisify(db.transaction(block).objectStore(block).count())).toBe(max + 1)
    }, 20_000)
    it.each([{ updatedAt: 'broken' }, { favorite: 'yes' }, { text: '' }])('fails on a damaged primary row, even if an index would omit it: %j', async (extra) => {
        const original = { ...storedHistory(1), ...extra }
        const { db, reader } = await setup([original])
        await expect(reader.capture(selection)).rejects.toMatchObject({ reason: 'backup-export-invalid' })
        expect(await promisify(db.transaction(HISTORY_STORE).objectStore(HISTORY_STORE).get('h1'))).toEqual(original)
    })
    it.each([undefined, null, 1, false, 2])('rejects invalid or missing private history projection %j while vocabulary-only capture remains valid', async (favoriteKey) => {
        const original = { ...storedHistory(1), favoriteKey }
        const word = backupVocabulary(1)
        const { db, reader } = await setup([original], [word])
        await expect(reader.capture(selection)).rejects.toMatchObject({ reason: 'backup-export-invalid' })
        const captured = await reader.capture({ history: false, vocabulary: true })
        expect(JSON.parse(captured.vocabulary?.[0]?.json ?? '{}')).toEqual(word)
        expect(captured).not.toHaveProperty('history')
        expect(await promisify(db.transaction(HISTORY_STORE).objectStore(HISTORY_STORE).get('h1'))).toEqual(original)
    })
    it('refuses a primary history row missing its current flag, without mutating it', async () => {
        const { favorite: _favorite, ...missing } = storedHistory(1)
        const { db, reader } = await setup([missing])
        await expect(reader.capture(selection)).rejects.toMatchObject({ reason: 'backup-export-invalid' })
        expect(await promisify(db.transaction(HISTORY_STORE).objectStore(HISTORY_STORE).get('h1'))).toEqual(missing)
    })
    it('rejects a count/cursor disagreement instead of publishing partial rows', async () => {
        const { reader } = await setup([storedHistory(1)])
        const original = Reflect.get(IDBObjectStore.prototype, 'count')
        vi.spyOn(IDBObjectStore.prototype, 'count').mockImplementation(function (this: IDBObjectStore, query) {
            const request = original.call(this, query)
            request.addEventListener('success', () => { Object.defineProperty(request, 'result', { value: request.result + 1 }) })
            return request
        })
        await expect(reader.capture(selection)).rejects.toMatchObject({ reason: 'backup-export-invalid' })
    })
    it('does not publish ended cursors when the transaction aborts before completion', async () => {
        const { reader } = await setup([storedHistory(1)])
        const original = Reflect.get(IDBObjectStore.prototype, 'openCursor')
        vi.spyOn(IDBObjectStore.prototype, 'openCursor').mockImplementation(function (this: IDBObjectStore, query, direction) {
            const request = original.call(this, query, direction)
            void Promise.resolve().then(() => request.addEventListener('success', () => { if (!request.result) this.transaction.abort() }))
            return request
        })
        await expect(reader.capture({ history: true, vocabulary: false })).rejects.toMatchObject({ reason: 'backup-export-failed' })
    })
    it('cancels a late open without starting a transaction or closing the shared database', async () => {
        const { db } = await setup()
        let finish!: (value: IDBDatabase) => void
        const opened = new Promise<IDBDatabase>((resolve) => { finish = resolve })
        const transaction = vi.spyOn(db, 'transaction')
        const close = vi.spyOn(db, 'close')
        const controller = new AbortController()
        const pending = createIndexedDbBackupSnapshotReader({ open: () => opened }, BACKUP_PARTS).capture(selection, controller.signal)
        controller.abort()
        finish(db)
        await expect(pending).rejects.toMatchObject({ reason: 'backup-export-failed' })
        expect(transaction).not.toHaveBeenCalled()
        expect(close).not.toHaveBeenCalled()
    })
    it('charges real compact UTF-8 bytes: exactly 64 MiB succeeds and one additional byte fails', async () => {
        const values = Array.from({ length: 170 }, (_, index) => storedHistory(index, { result: '', favorite: false }))
        let remaining = MAX_BACKUP_FILE_BYTES - new TextEncoder().encode(JSON.stringify(values.map(({ favoriteKey: _key, ...row }) => row))).byteLength
        for (const row of values) { const length = Math.min(400_000, remaining); row.result = 'a'.repeat(length); remaining -= length }
        expect(remaining).toBe(0)
        const { db, reader } = await setup(values)
        expect((await reader.capture({ history: true, vocabulary: false })).history).toHaveLength(170)
        const last = values.at(-1)!
        const write = db.transaction(HISTORY_STORE, 'readwrite')
        const done = completion(write)
        write.objectStore(HISTORY_STORE).put({ ...last, result: `${last.result}a` })
        await done
        await expect(reader.capture({ history: true, vocabulary: false })).rejects.toMatchObject({ reason: 'backup-too-large' })
        expect(await promisify(db.transaction(HISTORY_STORE).objectStore(HISTORY_STORE).count())).toBe(170)
    }, 30_000)
})
