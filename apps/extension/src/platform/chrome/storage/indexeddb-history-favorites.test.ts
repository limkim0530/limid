import 'fake-indexeddb/auto'
import { type HistoryItemV1, type NewHistoryEntry } from '@limid/contracts'
import { IDBCursor, IDBFactory, IDBObjectStore } from 'fake-indexeddb'
import { webcrypto } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { historyDedupeKey } from './history-dedupe-key'
import { completion, createDatabaseConnection, HISTORY_STORE, promisify } from './indexeddb-database'
import { createIndexedDbHistoryRepository } from './indexeddb-history-repository'

afterEach(() => vi.restoreAllMocks())
const digest = (algorithm: 'SHA-256', data: Uint8Array<ArrayBuffer>) => webcrypto.subtle.digest(algorithm, data)
const entry = (text: string, extra: Partial<NewHistoryEntry> = {}): NewHistoryEntry => ({ outputRenderingFormat: 'inherit' as const, text, result: `${text} result`, actionId: 'translate', actionName: 'Translate', providerId: 'p', providerName: 'Provider', modelId: 'm', sourceLanguage: 'auto', targetLanguage: 'zh-Hans', surface: 'workbench', ...extra })
const incoming = (text: string, extra: Partial<HistoryItemV1> = {}): HistoryItemV1 => ({ favorite: false, ...entry(text), schemaVersion: 1, id: `file-${text}`, dedupeKey: 'f'.repeat(64), createdAt: 1, updatedAt: 2, ...extra })

function setup(scanLimit?: number) {
    const connection = createDatabaseConnection({ indexedDB: new IDBFactory() })
    let id = 0
    let timestamp = 1000
    const repository = createIndexedDbHistoryRepository({ connection, digest, createId: () => `h${++id}`, now: () => ++timestamp, ...(scanLimit === undefined ? {} : { scanLimit }) })
    return { repository, connection }
}

async function seed(connection: ReturnType<typeof createDatabaseConnection>, rows: HistoryItemV1[]) {
    // Every row gets its real key, so these fixtures test capacity and merging rather than key handling.
    const keyed = await Promise.all(rows.map(async (row) => ({ ...row, dedupeKey: await historyDedupeKey(row, digest), favoriteKey: row.favorite ? 1 : 0 })))
    const db = await connection.open()
    const transaction = db.transaction(HISTORY_STORE, 'readwrite')
    const done = completion(transaction)
    for (const row of keyed) transaction.objectStore(HISTORY_STORE).put(row)
    await done
}

describe('persistent history favorites', () => {
    it('keeps identity, creation time and stars across a complete result replacement', async () => {
        const { repository, connection } = setup()
        const first = await repository.record(entry('same', { resultTruncated: true, usage: { outputTokens: 3 } }), { maxItems: 100 })
        expect(first.favorite).toBe(false)
        const starred = await repository.setFavorite(first.id, true)
        expect(starred).toMatchObject({ changed: true, item: { favorite: true, updatedAt: first.updatedAt } })
        expect(await repository.setFavorite(first.id, true)).toMatchObject({ changed: false })
        const next = await repository.record(entry('same', { result: 'new result', modelId: 'other-model' }), { maxItems: 100 })
        expect(next).toMatchObject({ id: first.id, createdAt: first.createdAt, favorite: true, result: 'new result', modelId: 'other-model' })
        expect(next.usage).toBeUndefined()
        expect(next.resultTruncated).toBeUndefined()
        expect(next).not.toHaveProperty('favoriteKey')
        const db = await connection.open()
        expect(await promisify(db.transaction(HISTORY_STORE).objectStore(HISTORY_STORE).get(first.id))).toMatchObject({ favorite: true, favoriteKey: 1 })
        expect(await repository.stats()).toEqual({ count: 1, favoriteCount: 1 })
        await repository.remove(first.id)
        expect(await repository.setFavorite(first.id, true)).toEqual({ changed: false })
        expect(await repository.remove(first.id)).toBe(false)
        expect(await repository.clear()).toBe(false)
    })
    it('only prunes ordinary entries, including after stars exceed a lowered target', async () => {
        const { repository } = setup()
        const old = await repository.record(entry('old star'), { maxItems: 3 })
        await repository.setFavorite(old.id, true)
        await repository.record(entry('ordinary one'), { maxItems: 3 })
        await repository.record(entry('ordinary two'), { maxItems: 3 })
        await repository.record(entry('ordinary three'), { maxItems: 3 })
        expect((await repository.list({ limit: 10 })).items.map((item) => item.text)).toEqual(['ordinary three', 'ordinary two', 'old star'])
        await repository.importMany([incoming('second star', { favorite: true }), incoming('third star', { favorite: true })], { maxItems: 3 })
        expect(await repository.stats()).toEqual({ count: 3, favoriteCount: 3 })
        await expect(repository.record(entry('no room'), { maxItems: 2 })).rejects.toMatchObject({ code: 'STORAGE_FAILED', reason: 'history-capacity', retryable: false })
        expect(await repository.stats()).toEqual({ count: 3, favoriteCount: 3 })
        // A successful existing-star update performs deferred ordinary cleanup and keeps every star.
        await repository.record(entry('old star', { result: 'updated' }), { maxItems: 2 })
        expect(await repository.stats()).toEqual({ count: 3, favoriteCount: 3 })
        await repository.setFavorite(old.id, false)
        expect(await repository.count()).toBe(3)
        await repository.record(entry('now allowed'), { maxItems: 3 })
        expect(await repository.stats()).toEqual({ count: 3, favoriteCount: 2 })
        expect((await repository.list({ limit: 10 })).items.some((item) => item.id === old.id)).toBe(false)
    })
    it('uses the real 5000 hard boundary and still updates an existing starred key', async () => {
        const { repository, connection } = setup()
        await seed(connection, Array.from({ length: 5000 }, (_, index) => incoming(`star-${index}`, { favorite: true })))
        expect(await repository.stats()).toEqual({ count: 5000, favoriteCount: 5000 })
        await expect(repository.record(entry('new ordinary'), { maxItems: 100 })).rejects.toMatchObject({ reason: 'history-capacity' })
        expect(await repository.importMany([incoming('new star', { favorite: true }), incoming('new ordinary')], { maxItems: 100 })).toEqual({ added: 0, updated: 0, skipped: 0, overflow: 2, pruned: 0 })
        expect(await repository.record(entry('star-0', { result: 'still saved' }), { maxItems: 100 })).toMatchObject({ id: 'file-star-0', favorite: true, result: 'still saved' })
        expect(await repository.count()).toBe(5000)
    }, 15000)
    it('isolates the starred scan domain, pages equal timestamps, and fully pages all entries without search', async () => {
        const { repository, connection } = setup()
        await seed(connection, [
            ...Array.from({ length: 31 }, (_, index) => incoming(`needle-${String(index).padStart(2, '0')}`, { favorite: true, updatedAt: 5 })),
            ...Array.from({ length: 2001 }, (_, index) => incoming(`ordinary-${index}`, { updatedAt: 100 + index })),
        ])
        const allSearch = await repository.list({ limit: 30, query: 'needle' })
        expect(allSearch.items).toEqual([])
        expect(allSearch.truncated).toBe(true)
        const first = await repository.list({ limit: 30, filter: 'favorites', query: 'needle' })
        expect(first.items).toHaveLength(30)
        expect(first.items.every((item) => item.favorite && !('favoriteKey' in item))).toBe(true)
        const second = await repository.list({ limit: 30, filter: 'favorites', query: 'needle', cursor: first.nextCursor! })
        expect(second.items.map((item) => item.text)).toEqual(['needle-00'])
        expect(second.nextCursor).toBeUndefined()
        expect(second.truncated).toBe(false)
        const seen: string[] = []
        let page = await repository.list({ limit: 100 })
        seen.push(...page.items.map((item) => item.id))
        while (page.nextCursor) {
            page = await repository.list({ limit: 100, cursor: page.nextCursor })
            seen.push(...page.items.map((item) => item.id))
        }
        expect(seen).toHaveLength(2032)
        expect(new Set(seen).size).toBe(2032)
        expect(await repository.stats()).toEqual({ count: 2032, favoriteCount: 31 })
    }, 15000)
    it('advances an empty truncated starred page by the last scanned row', async () => {
        const { repository } = setup(2)
        await repository.importMany([incoming('match', { updatedAt: 1, favorite: true }), incoming('no-a', { updatedAt: 2, favorite: true }), incoming('no-b', { updatedAt: 3, favorite: true })], { maxItems: 100 })
        const first = await repository.list({ limit: 30, filter: 'favorites', query: 'match' })
        expect(first).toMatchObject({ items: [], truncated: true, nextCursor: { id: 'file-no-a', updatedAt: 2 } })
        const second = await repository.list({ limit: 30, filter: 'favorites', query: 'match', cursor: first.nextCursor! })
        expect(second.items.map((item) => item.text)).toEqual(['match'])
        expect(second.nextCursor).toBeUndefined()
    })
    it('rolls back a failed marker write and keeps the numeric projection unchanged', async () => {
        const { repository, connection } = setup()
        const item = await repository.record(entry('safe'), { maxItems: 100 })
        vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementationOnce(() => { throw new Error('disk failure') })
        await expect(repository.setFavorite(item.id, true)).rejects.toMatchObject({ reason: 'history-failed' })
        const db = await connection.open()
        expect(await promisify(db.transaction(HISTORY_STORE).objectStore(HISTORY_STORE).get(item.id))).toMatchObject({ favorite: false, favoriteKey: 0 })
        expect(await repository.stats()).toEqual({ count: 1, favoriteCount: 0 })
    })
    it('rolls back insertion and pruning together, then lets the queue recover', async () => {
        const { repository } = setup()
        const kept = await repository.record(entry('kept'), { maxItems: 1 })
        vi.spyOn(IDBCursor.prototype, 'delete').mockImplementationOnce(() => { throw new Error('pruning failed') })
        await expect(repository.record(entry('rolled back'), { maxItems: 1 })).rejects.toMatchObject({ reason: 'history-failed' })
        expect((await repository.list({ limit: 30 })).items).toEqual([kept])
        await repository.record(entry('after failure'), { maxItems: 1 })
        expect((await repository.list({ limit: 30 })).items.map((item) => item.text)).toEqual(['after failure'])
    })
})

describe('star-preserving atomic import', () => {
    it('takes newer unstarred results without clearing a local star', async () => {
        const favorite = false
        const { repository } = setup()
        const local = await repository.record(entry('same', { resultTruncated: true, usage: { outputTokens: 2 } }), { maxItems: 100 })
        await repository.setFavorite(local.id, true)
        const newer = incoming('same', { updatedAt: local.updatedAt + 1, result: 'new', favorite })
        expect(await repository.importMany([newer], { maxItems: 100 })).toEqual({ added: 0, updated: 1, skipped: 0, overflow: 0, pruned: 0 })
        const stored = (await repository.list({ limit: 30 })).items[0]!
        expect(stored).toMatchObject({ favorite: true, id: local.id, result: 'new', createdAt: 1 })
        expect(stored.usage).toBeUndefined()
        expect(stored.resultTruncated).toBeUndefined()
    })
    it('merges an older star independently, preserves result time, and processes duplicate keys in order', async () => {
        const { repository } = setup()
        const local = await repository.record(entry('same', { result: 'local', usage: { outputTokens: 4 } }), { maxItems: 100 })
        const batch = [incoming('same', { favorite: true, updatedAt: local.updatedAt - 1 }), incoming('same', { favorite: false, updatedAt: local.updatedAt, result: 'equal' })]
        expect(await repository.importMany(batch, { maxItems: 100 })).toEqual({ added: 0, updated: 1, skipped: 1, overflow: 0, pruned: 0 })
        expect((await repository.list({ limit: 30 })).items[0]).toEqual({ ...local, favorite: true })
        expect(await repository.importMany(batch, { maxItems: 100 })).toEqual({ added: 0, updated: 0, skipped: 2, overflow: 0, pruned: 0 })
    })
    it('reports writes, overflow and actual pruning separately', async () => {
        const { repository } = setup()
        await repository.record(entry('local ordinary'), { maxItems: 100 })
        const result = await repository.importMany([incoming('older ordinary'), incoming('star', { favorite: true }), incoming('overflow ordinary')], { maxItems: 1 })
        expect(result).toEqual({ added: 2, updated: 0, skipped: 0, overflow: 1, pruned: 2 })
        expect(await repository.stats()).toEqual({ count: 1, favoriteCount: 1 })
    })
    it('checks eight replacement ids without overwriting another key and rolls back earlier writes', async () => {
        const connection = createDatabaseConnection({ indexedDB: new IDBFactory() })
        const createId = vi.fn(() => 'taken')
        const repository = createIndexedDbHistoryRepository({ connection, digest, createId })
        await seed(connection, [incoming('kept', { id: 'taken', favorite: true })])
        await expect(repository.importMany([incoming('earlier write'), incoming('colliding', { id: 'taken' })], { maxItems: 100 })).rejects.toMatchObject({ reason: 'history-failed' })
        expect(createId).toHaveBeenCalledTimes(8)
        expect((await repository.list({ limit: 30 })).items.map((item) => item.text)).toEqual(['kept'])
        createId.mockReturnValue('fresh')
        expect(await repository.importMany([incoming('colliding', { id: 'taken' })], { maxItems: 100 })).toMatchObject({ added: 1 })
        expect((await repository.list({ limit: 30 })).items.find((item) => item.text === 'colliding')?.id).toBe('fresh')
    })
    it('aborts a batch after a later put fails and preserves local stars', async () => {
        const { repository } = setup()
        await repository.importMany([incoming('kept', { favorite: true })], { maxItems: 100 })
        const original = Reflect.get(IDBObjectStore.prototype, 'put')
        vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, value, key) {
            if ((value as HistoryItemV1).text === 'fail') throw new Error('failed put')
            return key === undefined ? original.call(this, value) : original.call(this, value, key)
        })
        await expect(repository.importMany([incoming('earlier'), incoming('fail')], { maxItems: 100 })).rejects.toMatchObject({ reason: 'history-failed' })
        expect((await repository.list({ limit: 30 })).items.map((item) => item.text)).toEqual(['kept'])
        expect(await repository.stats()).toEqual({ count: 1, favoriteCount: 1 })
    })
})
