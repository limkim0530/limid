import 'fake-indexeddb/auto'
import { MAX_VOCABULARY_ITEMS, type VocabularyItemV1 } from '@limid/contracts'
import { IDBFactory } from 'fake-indexeddb'
import { describe, expect, it, vi } from 'vitest'
import { BY_UPDATED_INDEX, completion, createDatabaseConnection, promisify, VOCABULARY_STORE } from './indexeddb-database'
import { createIndexedDbVocabularyRepository } from './indexeddb-vocabulary-repository'

const row = (i: number): VocabularyItemV1 => ({ schemaVersion: 1, id: `word-${String(i).padStart(5, '0')}`, dedupeKey: i.toString(16).padStart(64, '0'), term: `term ${i}`, sourceLanguage: 'en', targetLanguage: 'ja', reviewCount: i === 0 ? 100 : 0, createdAt: i, updatedAt: i, description: 'explanation' })
async function setup(count: number) {
    const connection = createDatabaseConnection({ indexedDB: new IDBFactory() })
    const db = await connection.open()
    const transaction = db.transaction(VOCABULARY_STORE, 'readwrite')
    const done = completion(transaction)
    for (let i = 0; i < count; i += 1) transaction.objectStore(VOCABULARY_STORE).put(row(i))
    await done
    return { db, repository: createIndexedDbVocabularyRepository({ connection }), physical: () => promisify(db.transaction(VOCABULARY_STORE).objectStore(VOCABULARY_STORE).getAll()) }
}

describe('whole-store writing vocabulary', () => {
    it.each([0, 1, 10, 11, MAX_VOCABULARY_ITEMS])('reads all %i current rows and returns after one readonly transaction completes', async (count) => {
        const { db, repository } = await setup(count)
        const transaction = db.transaction.bind(db)
        let completed = false
        const transactions: IDBTransaction[] = []
        const spy = vi.spyOn(db, 'transaction').mockImplementation((stores, mode, options) => {
            const next = transaction(stores, mode, options)
            transactions.push(next)
            next.addEventListener('complete', () => { completed = true })
            return next
        })
        const put = vi.spyOn(IDBObjectStore.prototype, 'put')
        const update = vi.spyOn(IDBCursor.prototype, 'update')
        try {
            const words = await repository.generationWords()
            expect(completed).toBe(true)
            expect(transactions).toHaveLength(1)
            expect(transactions[0]!.mode).toBe('readonly')
            expect(words).toHaveLength(Math.min(count, 10))
            if (count) expect(words[0]).toEqual({ id: row(0).id, term: 'term 0', reviewCount: 100, sourceLanguage: 'en' })
            if (count === MAX_VOCABULARY_ITEMS) expect(words.map(item => item.term)).toEqual(['term 0', ...Array.from({ length: 9 }, (_, i) => `term ${MAX_VOCABULARY_ITEMS - i - 1}`)])
            for (const word of words) expect(Object.keys(word).sort()).toEqual(['id', 'reviewCount', 'sourceLanguage', 'term'])
            expect(put).not.toHaveBeenCalled()
            expect(update).not.toHaveBeenCalled()
        } finally { spy.mockRestore(); put.mockRestore(); update.mockRestore(); db.close() }
    }, 20_000)
    it('uses update time and stable IDs for ties, copies metadata and preserves every stored field', async () => {
        const { db, repository, physical } = await setup(4)
        const tx = db.transaction(VOCABULARY_STORE, 'readwrite')
        const done = completion(tx)
        tx.objectStore(VOCABULARY_STORE).clear()
        for (const [i, id, reviewCount, updatedAt] of [[0, 'Z', 8, 100], [1, 'a', 8, 100], [2, 'old-high', 9, 1], [3, 'new-low', 7, 1000]] as const) tx.objectStore(VOCABULARY_STORE).put({ ...row(i), id, reviewCount, updatedAt, description: 'x'.repeat(400_000) })
        await done
        const before = await physical()
        const words = await repository.generationWords()
        expect(words.map(item => item.id)).toEqual(['old-high', 'Z', 'a', 'new-low'])
        words[0]!.term = 'local edit'
        expect(await physical()).toEqual(before)
        expect((await repository.generationWords())[0]!.term).toBe('term 2')
        db.close()
    })
    it.each(['bad count', 'noncanonical term', 'bad id'])('rejects a %s row, waits for abort and leaves the queue and shared connection usable', async (fault) => {
        const { db, repository, physical } = await setup(1)
        const tx = db.transaction(VOCABULARY_STORE, 'readwrite'), done = completion(tx)
        const invalid = fault === 'bad count' ? { ...row(0), reviewCount: -1 } : fault === 'noncanonical term' ? { ...row(0), term: 'ice  cream' } : { ...row(0), id: 5 }
        tx.objectStore(VOCABULARY_STORE).clear()
        tx.objectStore(VOCABULARY_STORE).put(invalid)
        await done
        const before = await physical()
        let terminal = false
        const original = db.transaction.bind(db)
        const spy = vi.spyOn(db, 'transaction').mockImplementation((stores, mode, options) => {
            const next = original(stores, mode, options)
            next.addEventListener('abort', () => { terminal = true })
            return next
        })
        const close = vi.spyOn(db, 'close')
        try {
            const failure = repository.generationWords()
            const subsequent = repository.count()
            await expect(failure).rejects.toMatchObject({ code: 'STORAGE_FAILED', reason: 'vocabulary-failed' })
            expect(terminal).toBe(true)
            expect(await subsequent).toBe(1)
            expect(await physical()).toEqual(before)
            expect(close).not.toHaveBeenCalled()
        } finally { spy.mockRestore(); close.mockRestore(); db.close() }
    })
    it('isolates a native cursor-request abort from the shared db error listener and recovers the next read', async () => {
        const { db, repository } = await setup(2)
        // eslint-disable-next-line @typescript-eslint/unbound-method -- Reinvoke this native method with the real current index via .call below.
        const original = IDBIndex.prototype.openCursor
        const cursor = vi.spyOn(IDBIndex.prototype, 'openCursor').mockImplementationOnce(function (this: IDBIndex, range, direction) {
            expect(this.name).toBe(BY_UPDATED_INDEX)
            const request = original.call(this, range, direction)
            request.transaction!.abort()
            return request
        })
        const close = vi.spyOn(db, 'close')
        try {
            await expect(repository.generationWords()).rejects.toMatchObject({ code: 'STORAGE_FAILED' })
            expect(close).not.toHaveBeenCalled()
            expect(await repository.generationWords()).toHaveLength(2)
        } finally { cursor.mockRestore(); close.mockRestore(); db.close() }
    })
    it('rejects a store beyond current capacity without clearing it', async () => {
        const { db, repository } = await setup(MAX_VOCABULARY_ITEMS + 1)
        await expect(repository.generationWords()).rejects.toMatchObject({ code: 'STORAGE_FAILED', reason: 'vocabulary-failed' })
        expect(await repository.count()).toBe(MAX_VOCABULARY_ITEMS + 1)
        db.close()
    }, 20_000)
})
