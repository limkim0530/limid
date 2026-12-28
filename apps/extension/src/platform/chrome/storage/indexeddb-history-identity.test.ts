import 'fake-indexeddb/auto'
import { historyItemV1Schema, type HistoryItemV1, type NewHistoryEntry } from '@limid/contracts'
import { IDBFactory } from 'fake-indexeddb'
import { createHash, webcrypto } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import type { DigestLike } from './history-dedupe-key'
import { BY_DEDUPE_INDEX, completion, createDatabaseConnection, HISTORY_STORE, promisify } from './indexeddb-database'
import { createIndexedDbHistoryRepository } from './indexeddb-history-repository'

const digest: DigestLike = (algorithm, data) => webcrypto.subtle.digest(algorithm, data)
const row = (text: string, extra: Partial<HistoryItemV1> = {}): HistoryItemV1 => ({ outputRenderingFormat: 'inherit' as const, favorite: false,
    schemaVersion: 1, id: `file-${text}`, dedupeKey: 'f'.repeat(64), createdAt: 10, updatedAt: 20,
    text, result: 'Stored result', actionId: 'translate', actionName: 'Translate', sourceLanguage: 'auto', targetLanguage: 'zh-Hans',
    providerId: 'p', providerName: 'Provider', modelId: 'model', surface: 'workbench', ...extra,
})
const a = row('passage', { id: 'old-a', actionId: 'a\0auto', sourceLanguage: 'en', favorite: true, usage: { outputTokens: 3 }, resultTruncated: true })
const b = row('zh-Hans\0passage', { id: 'file-b', actionId: 'a', sourceLanguage: 'auto', targetLanguage: 'en', favorite: false })
const entry = (item: HistoryItemV1): NewHistoryEntry => {
    const { schemaVersion: _schemaVersion, id: _id, dedupeKey: _key, createdAt: _created, updatedAt: _updated, favorite: _favorite, ...value } = item
    return value
}
/** Independent current JSON UTF-8 encoding; never uses the production helper. */
function keyed(item: HistoryItemV1): HistoryItemV1 {
    const fields: unknown[] = [item.actionId, item.sourceLanguage, item.targetLanguage, item.text]
    if (item.contextualLookup) fields.push(['contextual-lookup', item.contextualLookup.start, item.contextualLookup.end])
    const bytes = JSON.stringify(['limid.history-key', 2, ...fields])
    return { ...item, dedupeKey: createHash('sha256').update(bytes, 'utf8').digest('hex') }
}
const publicRow = (item: HistoryItemV1) => historyItemV1Schema.parse(item)
function setup(options: { digest?: DigestLike; createId?: () => string } = {}) {
    const connection = createDatabaseConnection({ indexedDB: new IDBFactory() })
    let id = 0
    const repository = createIndexedDbHistoryRepository({ connection, digest, createId: () => `new-${++id}`, now: () => 1_000, ...options })
    return { connection, repository }
}
type Setup = ReturnType<typeof setup>
async function seed({ connection }: Setup, rows: HistoryItemV1[]) {
    const db = await connection.open()
    const transaction = db.transaction(HISTORY_STORE, 'readwrite')
    const done = completion(transaction)
    for (const item of rows) transaction.objectStore(HISTORY_STORE).put({ ...item, favoriteKey: item.favorite ? 1 : 0 })
    await done
}
async function rawRows({ connection }: Setup): Promise<unknown[]> {
    const db = await connection.open()
    const transaction = db.transaction(HISTORY_STORE, 'readonly')
    const done = completion(transaction)
    const result: unknown[] = await promisify(transaction.objectStore(HISTORY_STORE).getAll())
    await done
    return result
}
const counts = (added = 0, updated = 0, skipped = 0, overflow = 0, pruned = 0) => ({ added, updated, skipped, overflow, pruned })

describe('current history identities', () => {
    it('keeps ordinary text and two word occurrences separate and preserves a context star on retry', async () => {
        const test = setup()
        const text = 'The bank lends money beside the river bank.'
        const sources = [row(text, { id: 'ordinary' }), row(text, { id: 'first', contextualLookup: { start: 4, end: 8 } }), row(text, { id: 'second', contextualLookup: { start: text.lastIndexOf('bank'), end: text.lastIndexOf('bank') + 4 } })]
        const saved = await Promise.all(sources.map((source) => test.repository.record(entry(source), { maxItems: 100 })))
        expect(new Set(saved.map((item) => item.dedupeKey)).size).toBe(3)
        expect(new Set(saved.map((item) => item.id)).size).toBe(3)
        expect(saved.map((item) => item.dedupeKey)).toEqual(sources.map((item) => keyed(item).dedupeKey))
        await test.repository.setFavorite(saved[1]!.id, true)
        const retry = await test.repository.record({ ...entry(sources[1]!), result: 'New context result', usage: { outputTokens: 8 }, resultTruncated: false }, { maxItems: 100 })
        expect(retry).toMatchObject({ id: saved[1]!.id, createdAt: saved[1]!.createdAt, favorite: true, contextualLookup: { start: 4, end: 8 }, result: 'New context result', resultTruncated: false, usage: { outputTokens: 8 } })
        expect(await test.repository.stats()).toEqual({ count: 3, favoriteCount: 1 })
        expect((await test.repository.list({ limit: 100 })).items.find((item) => item.id === saved[2]!.id)).toEqual(saved[2])
    })

    it('recomputes shared source keys and merges only the same canonical context identity', async () => {
        const test = setup(), text = 'The bank is beside the river bank.'
        const ordinary = row(text, { id: 'ordinary' })
        const first = row(text, { id: 'first', contextualLookup: { start: 4, end: 8 }, favorite: true })
        const second = row(text, { id: 'second', contextualLookup: { start: text.lastIndexOf('bank'), end: text.lastIndexOf('bank') + 4 } })
        const newer = { ...first, id: 'foreign', updatedAt: 30, favorite: false, result: 'Newest first occurrence', resultTruncated: true }
        expect(await test.repository.importMany([ordinary, first, second, newer], { maxItems: 100 })).toEqual(counts(3, 1))
        const rows = (await test.repository.list({ limit: 100 })).items
        expect(rows).toHaveLength(3)
        expect(rows.find((item) => item.id === 'first')).toEqual({ ...newer, id: 'first', dedupeKey: keyed(first).dedupeKey, favorite: true })
        expect(rows.find((item) => item.id === 'second')).toEqual(keyed(second))
        expect(await test.repository.importMany([ordinary, first, second, newer], { maxItems: 100 })).toEqual(counts(0, 0, 4))
    })

    it('fails a same-digest different range safely and rolls back earlier writes in the same import batch', async () => {
        const text = 'The bank is beside the river bank.'
        const colliding: DigestLike = (algorithm, data) => new TextDecoder().decode(data).includes(text) ? Promise.resolve(new ArrayBuffer(32)) : digest(algorithm, data)
        const test = setup({ digest: colliding })
        const first = row(text, { id: 'first', dedupeKey: '0'.repeat(64), contextualLookup: { start: 4, end: 8 }, favorite: true })
        const second = row(text, { id: 'second', contextualLookup: { start: text.lastIndexOf('bank'), end: text.lastIndexOf('bank') + 4 } })
        await seed(test, [first])
        const before = await rawRows(test)
        await expect(test.repository.record(entry(second), { maxItems: 100 })).rejects.toMatchObject({ code: 'STORAGE_FAILED' })
        await expect(test.repository.importMany([row('Unrelated earlier item'), second], { maxItems: 100 })).rejects.toMatchObject({ code: 'STORAGE_FAILED' })
        expect(await rawRows(test)).toEqual(before)
    })

    it('rejects a bad imported range before its digest or write and refuses a malformed stored range', async () => {
        const spy = vi.fn<DigestLike>(digest), test = setup({ digest: spy })
        const source = row('The bank is open.', { id: 'first', contextualLookup: { start: 4, end: 8 } })
        await expect(test.repository.importMany([{ ...source, contextualLookup: { start: 4, end: 100 } }], { maxItems: 100 })).rejects.toMatchObject({ code: 'STORAGE_FAILED' })
        expect(spy).not.toHaveBeenCalled()
        const current = keyed(source)
        await seed(test, [{ ...current, contextualLookup: { start: 3, end: 9 } }])
        const before = await rawRows(test)
        await expect(test.repository.record(entry(source), { maxItems: 100 })).rejects.toMatchObject({ code: 'STORAGE_FAILED' })
        expect(await rawRows(test)).toEqual(before)
    })
    it.each([row('normal', { favorite: true }), a])('preserves the current key/id/creation/star for record of $id', async (source) => {
        const test = setup()
        const old = keyed(source)
        await seed(test, [old])
        const changed = { ...entry(source), providerId: 'other', modelId: 'new-model', result: 'New complete result', resultTruncated: false, usage: { inputTokens: 7 } }
        const saved = await test.repository.record(changed, { maxItems: 100 })
        expect(saved).toEqual({ ...changed, schemaVersion: 1, id: old.id, dedupeKey: old.dedupeKey, createdAt: old.createdAt, updatedAt: 1_000, favorite: true })
        expect(await test.repository.stats()).toEqual({ count: 1, favoriteCount: 1 })
        expect((await test.repository.list({ limit: 10 })).items).toEqual([saved])
    })

    it('keeps the current key for newer results and star-only imports, including equal-time replays', async () => {
        const test = setup()
        const old = keyed(row('same', { id: 'local', usage: { outputTokens: 5 }, resultTruncated: true }))
        await seed(test, [old])
        const olderStar = { ...old, id: 'foreign', dedupeKey: '0'.repeat(64), favorite: true, updatedAt: 19, createdAt: 1, result: 'Older wrong result' }
        const equal = { ...olderStar, favorite: false, updatedAt: 20, result: 'Equal wrong result' }
        expect(await test.repository.importMany([olderStar, equal], { maxItems: 100 })).toEqual(counts(0, 1, 1))
        expect((await test.repository.list({ limit: 10 })).items).toEqual([{ ...publicRow(old), favorite: true }])
        const newer = { ...entry(old), schemaVersion: 1 as const, id: 'foreign', dedupeKey: 'f'.repeat(64), createdAt: 5, updatedAt: 30,
            favorite: false, result: 'Newer result', providerId: 'other', modelId: 'new', usage: { inputTokens: 8 }, resultTruncated: false }
        expect(await test.repository.importMany([newer], { maxItems: 100 })).toEqual(counts(0, 1))
        const expected = { ...newer, id: old.id, dedupeKey: old.dedupeKey, createdAt: 5, favorite: true }
        expect((await test.repository.list({ limit: 10 })).items).toEqual([expected])
        expect(await test.repository.importMany([olderStar, equal, newer], { maxItems: 100 })).toEqual(counts(0, 0, 3))
        expect((await test.repository.list({ limit: 10 })).items).toEqual([expected])
    })

    it('does not borrow a different current NUL identity’s star, id, creation, result or truncation during record', async () => {
        const test = setup()
        const old = keyed(a)
        expect(old.dedupeKey).not.toBe(keyed(b).dedupeKey)
        await seed(test, [old])
        const before = (await rawRows(test))[0]
        const saved = await test.repository.record(entry(b), { maxItems: 100 })
        expect(saved).toEqual({ ...entry(b), schemaVersion: 1, id: 'new-1', dedupeKey: keyed(b).dedupeKey, createdAt: 1_000, updatedAt: 1_000, favorite: false })
        expect((await rawRows(test)).find((item) => (item as HistoryItemV1).id === old.id)).toEqual(before)
        expect(await test.repository.stats()).toEqual({ count: 2, favoriteCount: 1 })
        const updatedA = await test.repository.record({ ...entry(a), result: 'A retranslated' }, { maxItems: 100 })
        expect(updatedA).toMatchObject({ id: old.id, dedupeKey: old.dedupeKey, createdAt: 10, favorite: true, result: 'A retranslated' })
        expect((await test.repository.list({ limit: 10 })).items.find((item) => item.id === saved.id)).toEqual(saved)
    })

    it('recomputes shared source keys and merges only true identities in file order and on a second import', async () => {
        const test = setup()
        const items = [{ ...a, dedupeKey: '0'.repeat(64) }, { ...b, dedupeKey: '0'.repeat(64) }, { ...a, updatedAt: 30, favorite: false, result: 'Newest A', usage: { outputTokens: 8 }, resultTruncated: false }, { ...b, result: 'Equal B loses' }]
        expect(await test.repository.importMany(items, { maxItems: 100 })).toEqual(counts(2, 1, 1))
        const expected = [
            { ...items[2], dedupeKey: keyed(a).dedupeKey, favorite: true },
            { ...b, dedupeKey: keyed(b).dedupeKey },
        ]
        expect((await test.repository.list({ limit: 10 })).items).toEqual(expected)
        expect(await test.repository.importMany(items, { maxItems: 100 })).toEqual(counts(0, 0, 4))
        expect((await test.repository.list({ limit: 10 })).items).toEqual(expected)
        expect(await test.repository.stats()).toEqual({ count: 2, favoriteCount: 1 })
    })

    it('allocates a new id when a different current identity’s source id is occupied', async () => {
        const test = setup()
        await seed(test, [keyed(a)])
        const before = (await rawRows(test))[0]
        expect(await test.repository.importMany([{ ...b, id: a.id, dedupeKey: keyed(a).dedupeKey }], { maxItems: 100 })).toEqual(counts(1))
        expect((await test.repository.list({ limit: 10 })).items.find((item) => item.text === b.text)).toEqual({ ...b, id: 'new-1', dedupeKey: keyed(b).dedupeKey })
        expect((await rawRows(test)).find((item) => (item as HistoryItemV1).id === a.id)).toEqual(before)
    })

    it.each([{ result: 7 }, { favorite: undefined }, { favoriteKey: 0 }])('rejects a malformed current candidate and rolls back earlier batch writes: %j', async (bad) => {
        const test = setup()
        await seed(test, [keyed(a)])
        const db = await test.connection.open()
        const tx = db.transaction(HISTORY_STORE, 'readwrite')
        const done = completion(tx)
        tx.objectStore(HISTORY_STORE).put({ ...keyed(a), favoriteKey: 1, ...bad })
        await done
        const before = await rawRows(test)
        await expect(test.repository.record(entry(a), { maxItems: 100 })).rejects.toMatchObject({ reason: 'history-failed' })
        await expect(test.repository.setFavorite(a.id, false)).rejects.toMatchObject({ reason: 'history-failed' })
        await expect(test.repository.list({ limit: 10 })).rejects.toMatchObject({ reason: 'history-failed' })
        await expect(test.repository.importMany([row('earlier'), { ...a, updatedAt: 100 }], { maxItems: 100 })).rejects.toMatchObject({ reason: 'history-failed' })
        expect(await rawRows(test)).toEqual(before)
        expect(await test.repository.importMany([row('recovered')], { maxItems: 100 })).toEqual(counts(1))
    })

    it('protects a current key occupied by another identity without borrowing its star or id', async () => {
        let inject = true
        const injected: DigestLike = (algorithm, data) => inject && new TextDecoder().decode(data).includes('a\\u0000auto')
            ? Promise.resolve(Uint8Array.from({ length: 32 }, () => 0xab).buffer) : digest(algorithm, data)
        const test = setup({ digest: injected })
        const occupied = { ...row('unrelated', { id: 'occupied', favorite: true }), dedupeKey: 'ab'.repeat(32) }
        await seed(test, [occupied])
        const before = await rawRows(test)
        await expect(test.repository.record(entry(a), { maxItems: 100 })).rejects.toMatchObject({ reason: 'history-failed' })
        await expect(test.repository.importMany([row('earlier'), a], { maxItems: 100 })).rejects.toMatchObject({ reason: 'history-failed' })
        expect(await rawRows(test)).toEqual(before)
        inject = false
        expect(await test.repository.importMany([row('recovered')], { maxItems: 100 })).toEqual(counts(1))
    })

    it('reads its sole current candidate exactly once and preserves the matched row', async () => {
        const test = setup({ digest: () => Promise.resolve(Uint8Array.from({ length: 32 }, () => 0xab).buffer) })
        const old = { ...a, dedupeKey: 'ab'.repeat(32) }
        await seed(test, [old])
        const reads = vi.spyOn(IDBIndex.prototype, 'get')
        expect(await test.repository.record(entry(a), { maxItems: 100 })).toEqual({ ...publicRow(old), updatedAt: 1_000 })
        expect(reads.mock.calls.filter(([key]) => key === old.dedupeKey)).toHaveLength(1)
        expect(await test.repository.stats()).toEqual({ count: 1, favoriteCount: 1 })
    })

    it('does not open a write transaction when the single digest fails and lets a later call recover', async () => {
        let fail = true
        const test = setup({ digest: (algorithm, data) => fail ? Promise.reject(new Error('Private digest failure')) : digest(algorithm, data) })
        await seed(test, [keyed(a)])
        const before = await rawRows(test)
        const open = vi.spyOn(test.connection, 'open')
        await expect(test.repository.importMany([row('earlier'), b], { maxItems: 100 })).rejects.toMatchObject({ code: 'STORAGE_FAILED', reason: 'history-failed' })
        expect(open).not.toHaveBeenCalled()
        expect(await rawRows(test)).toEqual(before)
        fail = false
        expect(await test.repository.importMany([b], { maxItems: 100 })).toEqual(counts(1))
    })

    it('rolls back a late put that would update a current row and restores the queue after abort', async () => {
        const test = setup()
        await seed(test, [keyed(a)])
        const before = await rawRows(test)
        const put = Reflect.get(IDBObjectStore.prototype, 'put')
        const fault = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, value, key) {
            if ((value as HistoryItemV1).id === a.id) throw new DOMException('Private failure', 'QuotaExceededError')
            return key === undefined ? put.call(this, value) : put.call(this, value, key)
        })
        await expect(test.repository.importMany([row('earlier'), { ...a, updatedAt: 100 }], { maxItems: 100 })).rejects.toMatchObject({ reason: 'history-failed' })
        expect(await rawRows(test)).toEqual(before)
        fault.mockRestore()
        expect(await test.repository.importMany([b], { maxItems: 100 })).toEqual(counts(1))
    })

    it('waits for a real asynchronous constraint abort before starting the next queued digest', async () => {
        let phase = 'idle'
        const nextDigestPhases: string[] = []
        const test = setup({ digest: (algorithm, data) => {
            if (new TextDecoder().decode(data).includes('recovery-after-abort')) nextDigestPhases.push(phase)
            return digest(algorithm, data)
        } })
        await seed(test, [keyed(a)])
        const before = await rawRows(test)
        const db = await test.connection.open()
        const transaction = db.transaction.bind(db)
        vi.spyOn(db, 'transaction').mockImplementation((stores, mode, options) => {
            const value = transaction(stores, mode, options)
            if (mode === 'readwrite') value.addEventListener('abort', () => { phase = 'aborted' })
            return value
        })
        const put = Reflect.get(IDBObjectStore.prototype, 'put')
        const fault = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, value, key) {
            if ((value as HistoryItemV1).text === 'async-fault') {
                phase = 'request-failed'
                // Native index enforcement fails asynchronously, after an earlier batch put.
                return put.call(this, { ...(value as HistoryItemV1), dedupeKey: keyed(a).dedupeKey })
            }
            return key === undefined ? put.call(this, value) : put.call(this, value, key)
        })
        const failure = test.repository.importMany([row('earlier'), row('async-fault')], { maxItems: 100 })
        const recovered = test.repository.importMany([row('recovery-after-abort')], { maxItems: 100 })
        await expect(failure).rejects.toMatchObject({ reason: 'history-failed' })
        expect(await recovered).toEqual(counts(1))
        expect(nextDigestPhases).toEqual(['aborted'])
        fault.mockRestore()
        const rows = await rawRows(test)
        expect(rows.find((item) => (item as HistoryItemV1).id === a.id)).toEqual(before[0])
        expect(rows).toHaveLength(2)
        expect(rows.some((item) => ['earlier', 'async-fault'].includes((item as HistoryItemV1).text))).toBe(false)
    })

    it('does not overwrite occupied ids after eight attempts and rolls back a preceding insert', async () => {
        const createId = vi.fn(() => a.id)
        const test = setup({ createId })
        await seed(test, [keyed(a)])
        const before = await rawRows(test)
        await expect(test.repository.importMany([row('earlier'), { ...b, id: a.id }], { maxItems: 100 })).rejects.toMatchObject({ reason: 'history-failed' })
        expect(createId).toHaveBeenCalledTimes(8)
        expect(await rawRows(test)).toEqual(before)
        createId.mockReturnValue('recovered-id')
        expect(await test.repository.importMany([{ ...b, id: a.id }], { maxItems: 100 })).toEqual(counts(1))
        expect((await test.repository.list({ limit: 10 })).items.find((item) => item.text === b.text)?.id).toBe('recovered-id')
    })

    it('cannot borrow another NUL identity’s star at the real 5000 boundary, but can still update that true identity', async () => {
        const test = setup()
        await seed(test, [keyed(a), ...Array.from({ length: 4999 }, (_, index) => keyed(row(`star-${index}`, { favorite: true })))])
        const before = await rawRows(test)
        await expect(test.repository.record(entry(b), { maxItems: 5000 })).rejects.toMatchObject({ reason: 'history-capacity', retryable: false })
        expect(await test.repository.importMany([b], { maxItems: 5000 })).toEqual(counts(0, 0, 0, 1))
        expect(await rawRows(test)).toEqual(before)
        expect(await test.repository.stats()).toEqual({ count: 5000, favoriteCount: 5000 })
        expect(await test.repository.record({ ...entry(a), result: 'Still saved' }, { maxItems: 100 })).toEqual({ ...publicRow(keyed(a)), result: 'Still saved', updatedAt: 1_000 })
        expect(await test.repository.count()).toBe(5000)
    }, 15000)

    it('keeps current rows unchanged on list and statistics', async () => {
        const test = setup()
        const rows = [keyed(row('ordinary')), keyed({ ...b, updatedAt: 30 })]
        await seed(test, rows)
        const before = await rawRows(test)
        expect((await test.repository.list({ limit: 10 })).items).toEqual([publicRow(rows[1]!), publicRow(rows[0]!)])
        expect(await test.repository.stats()).toEqual({ count: 2, favoriteCount: 0 })
        expect(await rawRows(test)).toEqual(before)
        const db = await test.connection.open()
        expect(db.version).toBe(3)
        expect(db.transaction(HISTORY_STORE).objectStore(HISTORY_STORE).index(BY_DEDUPE_INDEX).unique).toBe(true)
    })
})


describe('result format and history recency', () => {
    it('keeps the canonical ordinary and two occurrence identities unchanged by output format', async () => {
        const test = setup()
        const text = 'The bank lends money beside the river bank.'
        for (const contextualLookup of [undefined, { start: 4, end: 8 }, { start: 38, end: 42 }]) {
            const saved = await test.repository.record(entry(row(text, { contextualLookup, outputRenderingFormat: 'text', result: 'old text' })), { maxItems: 100 })
            await test.repository.setFavorite(saved.id, true)
            const next = await test.repository.record(entry(row(text, { contextualLookup, outputRenderingFormat: 'markdown', result: '**new result**', usage: { outputTokens: 4 }, resultTruncated: true })), { maxItems: 100 })
            expect(next).toMatchObject({ id: saved.id, createdAt: saved.createdAt, dedupeKey: keyed(saved).dedupeKey, favorite: true, result: '**new result**', outputRenderingFormat: 'markdown', usage: { outputTokens: 4 }, resultTruncated: true })
            expect(next).not.toHaveProperty('favoriteKey')
        }
        expect((await test.repository.list({ limit: 100 })).items).toHaveLength(3)
    })
    it.each([19, 20, 21])('merges incoming updatedAt=%s with body and format from the same winner and a star union', async updatedAt => {
        const test = setup()
        const local = keyed(row('same', { id: 'local', createdAt: 10, updatedAt: 20, result: 'local body', outputRenderingFormat: 'text', resultTruncated: false, usage: { outputTokens: 1 } }))
        await seed(test, [local])
        const incoming = row('same', { id: 'incoming', createdAt: 5, updatedAt, result: '**incoming body**', outputRenderingFormat: 'markdown', favorite: true, resultTruncated: true, usage: { outputTokens: 9 } })
        await test.repository.importMany([incoming], { maxItems: 100 })
        const saved = (await test.repository.list({ limit: 100 })).items[0]!
        expect(saved).toMatchObject(updatedAt > 20 ? { id: 'local', favorite: true, result: '**incoming body**', outputRenderingFormat: 'markdown', usage: { outputTokens: 9 }, resultTruncated: true } : { id: 'local', favorite: true, result: 'local body', outputRenderingFormat: 'text', usage: { outputTokens: 1 }, resultTruncated: false })
        const before = await rawRows(test)
        expect(await test.repository.importMany([incoming], { maxItems: 100 })).toEqual(counts(0, 0, 1))
        expect(await rawRows(test)).toEqual(before)
    })
    it('rejects invalid format before importing any member of that batch and leaves earlier confirmed data intact', async () => {
        const test = setup()
        const confirmed = keyed(row('confirmed', { outputRenderingFormat: 'text' }))
        await test.repository.importMany([confirmed], { maxItems: 100 })
        const bad = row('bad', { outputRenderingFormat: 'markdown' })
        Reflect.deleteProperty(bad, 'outputRenderingFormat')
        const before = await rawRows(test)
        await expect(test.repository.importMany([row('would be added'), bad], { maxItems: 100 })).rejects.toMatchObject({ code: 'STORAGE_FAILED' })
        expect(await rawRows(test)).toEqual(before)
    })
})
