import 'fake-indexeddb/auto'
import { IDBDatabase as FakeDatabase, IDBFactory, IDBObjectStore } from 'fake-indexeddb'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { listStep, readSample } from '../../../test-utils/older-format'
import { BY_DEDUPE_INDEX, BY_FAVORITE_UPDATED_INDEX, BY_UPDATED_INDEX, createDatabaseConnection, DATABASE_NAME, databaseSteps, HISTORY_STORE, promisify, VOCABULARY_STORE, type DatabaseStep } from './indexeddb-database'
import { createIndexedDbHistoryRepository } from './indexeddb-history-repository'
import { createIndexedDbVocabularyRepository } from './indexeddb-vocabulary-repository'

afterEach(() => vi.restoreAllMocks())

function indexes(store: IDBObjectStore) {
    store.createIndex(BY_UPDATED_INDEX, ['updatedAt', 'id'])
    store.createIndex(BY_DEDUPE_INDEX, 'dedupeKey', { unique: true })
    if (store.name === HISTORY_STORE) store.createIndex(BY_FAVORITE_UPDATED_INDEX, ['favoriteKey', 'updatedAt', 'id'])
}
/** Current metadata fixtures; mutations deliberately create a malformed V3. */
async function currentDatabase(factory: IDBFactory, mutate?: (db: IDBDatabase, transaction: IDBTransaction) => void) {
    const request = factory.open(DATABASE_NAME, 3)
    request.onupgradeneeded = () => {
        for (const name of [HISTORY_STORE, VOCABULARY_STORE]) indexes(request.result.createObjectStore(name, { keyPath: 'id' }))
        mutate?.(request.result, request.transaction!)
    }
    return promisify(request)
}
function expectCurrentMetadata(db: IDBDatabase) {
    expect(db.version).toBe(3)
    expect([...db.objectStoreNames]).toEqual([HISTORY_STORE, VOCABULARY_STORE])
    for (const name of [HISTORY_STORE, VOCABULARY_STORE]) {
        const store = db.transaction(name).objectStore(name)
        expect(store.keyPath).toBe('id')
        expect(store.autoIncrement).toBe(false)
        expect([...store.indexNames]).toEqual(name === HISTORY_STORE ? [BY_DEDUPE_INDEX, BY_FAVORITE_UPDATED_INDEX, BY_UPDATED_INDEX] : [BY_DEDUPE_INDEX, BY_UPDATED_INDEX])
        expect(store.index(BY_DEDUPE_INDEX).keyPath).toBe('dedupeKey')
        expect(store.index(BY_DEDUPE_INDEX).unique).toBe(true)
        expect(store.index(BY_UPDATED_INDEX).keyPath).toEqual(['updatedAt', 'id'])
        expect(store.index(BY_UPDATED_INDEX).unique).toBe(false)
        if (name === HISTORY_STORE) {
            expect(store.index(BY_FAVORITE_UPDATED_INDEX).keyPath).toEqual(['favoriteKey', 'updatedAt', 'id'])
            expect(store.index(BY_FAVORITE_UPDATED_INDEX).unique).toBe(false)
        }
        for (const index of store.indexNames) expect(store.index(index).multiEntry).toBe(false)
    }
}

describe('current V3 database', () => {
    it('creates and reopens complete current metadata without reading or writing any rows', async () => {
        const factory = new IDBFactory()
        const cursor = vi.spyOn(IDBObjectStore.prototype, 'openCursor')
        const getAll = vi.spyOn(IDBObjectStore.prototype, 'getAll')
        const count = vi.spyOn(IDBObjectStore.prototype, 'count')
        const put = vi.spyOn(IDBObjectStore.prototype, 'put')
        const connection = createDatabaseConnection({ indexedDB: factory })
        const first = connection.open()
        expect(connection.open()).toBe(first)
        const db = await first
        expectCurrentMetadata(db)
        db.close()
        const reopened = await createDatabaseConnection({ indexedDB: factory }).open()
        expectCurrentMetadata(reopened)
        expect(cursor).not.toHaveBeenCalled()
        expect(getAll).not.toHaveBeenCalled()
        expect(count).not.toHaveBeenCalled()
        expect(put).not.toHaveBeenCalled()
        reopened.close()
    })
    const mutations: [string, (db: IDBDatabase, transaction: IDBTransaction) => void][] = [
        ['missing store', (db) => db.deleteObjectStore(VOCABULARY_STORE)],
        ['extra store', (db) => { db.createObjectStore('extra', { keyPath: 'id' }) }],
        ['wrong store keyPath', (db) => { db.deleteObjectStore(HISTORY_STORE); indexes(db.createObjectStore(HISTORY_STORE, { keyPath: 'wrong' })) }],
        ['autoIncrement store', (db) => { db.deleteObjectStore(VOCABULARY_STORE); indexes(db.createObjectStore(VOCABULARY_STORE, { keyPath: 'id', autoIncrement: true })) }],
        ['missing index', (_db, tx) => tx.objectStore(HISTORY_STORE).deleteIndex(BY_FAVORITE_UPDATED_INDEX)],
        ['extra index', (_db, tx) => { tx.objectStore(VOCABULARY_STORE).createIndex('extra', 'term') }],
        ['wrong keyPath', (_db, tx) => { const store = tx.objectStore(VOCABULARY_STORE); store.deleteIndex(BY_UPDATED_INDEX); store.createIndex(BY_UPDATED_INDEX, ['id', 'updatedAt']) }],
        ['wrong unique', (_db, tx) => { const store = tx.objectStore(HISTORY_STORE); store.deleteIndex(BY_DEDUPE_INDEX); store.createIndex(BY_DEDUPE_INDEX, 'dedupeKey') }],
        ['wrong multiEntry', (_db, tx) => { const store = tx.objectStore(VOCABULARY_STORE); store.deleteIndex(BY_DEDUPE_INDEX); store.createIndex(BY_DEDUPE_INDEX, 'dedupeKey', { unique: true, multiEntry: true }) }],
    ]
    it.each(mutations)('rejects and closes malformed current metadata (%s), with no automatic repair', async (_name, mutate) => {
        const factory = new IDBFactory()
        const damaged = await currentDatabase(factory, mutate)
        damaged.close()
        const connection = createDatabaseConnection({ indexedDB: factory })
        const close = vi.spyOn(FakeDatabase.prototype, 'close')
        const remove = vi.spyOn(factory, 'deleteDatabase')
        const createIndex = vi.spyOn(IDBObjectStore.prototype, 'createIndex')
        await expect(connection.open()).rejects.toThrow('current schema is invalid')
        expect(close).toHaveBeenCalledOnce()
        expect(remove).not.toHaveBeenCalled()
        expect(createIndex).not.toHaveBeenCalled()
        close.mockRestore()
        createIndex.mockRestore()
        // Only the test explicitly removes this isolated target; product open never deletes it.
        await promisify(factory.deleteDatabase(DATABASE_NAME))
        const recovered = await connection.open()
        expectCurrentMetadata(recovered)
        recovered.close()
    })
    it('aborts an initialization exception and releases its failed cache before a fresh creation', async () => {
        const factory = new IDBFactory()
        const connection = createDatabaseConnection({ indexedDB: factory })
        const createIndex = vi.spyOn(IDBObjectStore.prototype, 'createIndex').mockImplementationOnce(() => { throw new Error('initialization fault') })
        await expect(connection.open()).rejects.toThrow('could not be opened')
        createIndex.mockRestore()
        expect(await factory.databases()).toEqual([])
        const recovered = await connection.open()
        expectCurrentMetadata(recovered)
        recovered.close()
    })
    it.each([1, 4])('refuses non-current version %s without creating indexes or deleting the database', async (version) => {
        const factory = new IDBFactory()
        const other = await promisify(factory.open(DATABASE_NAME, version))
        other.close()
        const createIndex = vi.spyOn(IDBObjectStore.prototype, 'createIndex')
        const remove = vi.spyOn(factory, 'deleteDatabase')
        await expect(createDatabaseConnection({ indexedDB: factory }).open()).rejects.toThrow('could not be opened')
        expect(createIndex).not.toHaveBeenCalled()
        expect(remove).not.toHaveBeenCalled()
    })
})

/** The database of the first published version, written out: it must open in every later one. Do not change it. */
async function firstDatabase(factory: IDBFactory): Promise<void> {
    const request = factory.open('limid', 3)
    request.onupgradeneeded = () => {
        const history = request.result.createObjectStore('history', { keyPath: 'id' })
        history.createIndex('updatedAt_id', ['updatedAt', 'id'])
        history.createIndex('dedupeKey', 'dedupeKey', { unique: true })
        history.createIndex('favorite_updatedAt_id', ['favoriteKey', 'updatedAt', 'id'])
        const vocabulary = request.result.createObjectStore('vocabulary', { keyPath: 'id' })
        vocabulary.createIndex('updatedAt_id', ['updatedAt', 'id'])
        vocabulary.createIndex('dedupeKey', 'dedupeKey', { unique: true })
        for (const item of readSample('history-1')) history.add({ ...item, favoriteKey: item.favorite ? 1 : 0 })
        for (const item of readSample('vocabulary-1')) vocabulary.add(item)
    }
    ;(await promisify(request)).close()
}

describe('databases of an older version', () => {
    it('opens the first published one with everything in it', async () => {
        const factory = new IDBFactory()
        await firstDatabase(factory)
        const connection = createDatabaseConnection({ indexedDB: factory })
        const { items } = await createIndexedDbHistoryRepository({ connection }).list({ limit: 10 })
        expect(items).toEqual(expect.arrayContaining(readSample('history-1')))
        expect((await createIndexedDbVocabularyRepository({ connection }).list({ limit: 10 })).items).toEqual(readSample('vocabulary-1'))
    })

    /** An imagined version 1: no index over the favorites, and a word was called `word`. */
    async function older(factory: IDBFactory): Promise<void> {
        const request = factory.open(DATABASE_NAME, 1)
        request.onupgradeneeded = () => {
            for (const name of [HISTORY_STORE, VOCABULARY_STORE]) indexes(request.result.createObjectStore(name, { keyPath: 'id' }))
            request.transaction!.objectStore(HISTORY_STORE).deleteIndex(BY_FAVORITE_UPDATED_INDEX)
            for (const item of readSample('history-1')) request.transaction!.objectStore(HISTORY_STORE).add(item)
            for (const { term, ...item } of readSample('vocabulary-1')) request.transaction!.objectStore(VOCABULARY_STORE).add({ ...item, word: term })
        }
        ;(await promisify(request)).close()
    }
    /** One request after another: the browser keeps the transaction open while each is answered. */
    const rewrite = async (store: IDBObjectStore, change: (row: Record<string, unknown>) => object): Promise<void> => {
        for (const row of await promisify(store.getAll() as IDBRequest<Record<string, unknown>[]>)) await promisify(store.put(change(row)))
    }
    const addIndex: DatabaseStep = (_db, transaction) => { transaction.objectStore(HISTORY_STORE).createIndex(BY_FAVORITE_UPDATED_INDEX, ['favoriteKey', 'updatedAt', 'id']) }
    const changeRows: DatabaseStep = async (_db, transaction) => {
        await rewrite(transaction.objectStore(HISTORY_STORE), (item) => ({ ...item, favoriteKey: item.favorite ? 1 : 0 }))
        await rewrite(transaction.objectStore(VOCABULARY_STORE), ({ word, ...item }) => ({ ...item, term: word }))
    }
    const stored = async (factory: IDBFactory): Promise<{ version: number; words: unknown[]; indexes: string[] }> => {
        const db = await promisify(factory.open(DATABASE_NAME)), transaction = db.transaction([HISTORY_STORE, VOCABULARY_STORE])
        const result = { version: db.version, indexes: [...transaction.objectStore(HISTORY_STORE).indexNames], words: await promisify(transaction.objectStore(VOCABULARY_STORE).getAll()) }
        db.close()
        return result
    }

    it('goes through every version and keeps the entries', async () => {
        listStep(databaseSteps, 1, addIndex)
        listStep(databaseSteps, 2, changeRows)
        const factory = new IDBFactory(), failed = vi.fn()
        await older(factory)
        const connection = createDatabaseConnection({ indexedDB: factory, onUpgradeFailed: failed })
        expectCurrentMetadata(await connection.open())
        const history = createIndexedDbHistoryRepository({ connection })
        expect((await history.list({ limit: 10, filter: 'favorites' })).items).toEqual([readSample('history-1')[0]])
        expect((await createIndexedDbVocabularyRepository({ connection }).list({ limit: 10 })).items).toEqual(readSample('vocabulary-1'))
        expect(failed).not.toHaveBeenCalled()
    })

    it.each<[string, DatabaseStep | undefined]>([
        ['a step that fails after writing', async (db, transaction) => { await changeRows(db, transaction); throw new TypeError('broken step') }],
        ['a request the database refuses', async (_db, transaction) => { await promisify(transaction.objectStore(VOCABULARY_STORE).add(readSample('vocabulary-1')[0])) }],
        ['a step that leaves an incomplete database', (db) => { db.deleteObjectStore(VOCABULARY_STORE) }],
        ['no step', undefined],
    ])('leaves everything as it was after %s, and tries again on the next open', async (_name, step) => {
        const factory = new IDBFactory(), failed = vi.fn()
        await older(factory)
        const before = await stored(factory)
        listStep(databaseSteps, 1, addIndex)
        if (step) listStep(databaseSteps, 2, step)
        const connection = createDatabaseConnection({ indexedDB: factory, onUpgradeFailed: failed })
        await expect(connection.open()).rejects.toThrow('could not be opened')
        expect(failed).toHaveBeenCalledOnce()
        expect(await stored(factory)).toEqual(before)
        expect(before).toMatchObject({ version: 1, words: [{ word: 'serendipity' }] })
        listStep(databaseSteps, 2, changeRows)
        const db = await connection.open()
        expectCurrentMetadata(db)
        db.close()
    })
})

describe('connection cache ownership', () => {
    function controlledFactory() {
        const requests: IDBOpenDBRequest[] = []
        const open = vi.fn(() => { const request = {} as IDBOpenDBRequest; requests.push(request); return request })
        return { requests, open, connection: createDatabaseConnection({ indexedDB: { open } as unknown as IDBFactory }) }
    }
    function succeed(request: IDBOpenDBRequest, db: IDBDatabase) {
        Object.defineProperty(request, 'result', { value: db })
        request.onsuccess!.call(request, new Event('success'))
    }
    it('closes a blocked request?s late success without disturbing the new opening', async () => {
        const { requests, connection } = controlledFactory()
        const first = connection.open()
        requests[0]!.onblocked!.call(requests[0]!, new Event('blocked') as IDBVersionChangeEvent)
        await expect(first).rejects.toThrow('blocked')
        const second = connection.open()
        const late = await currentDatabase(new IDBFactory())
        const close = vi.spyOn(late, 'close')
        succeed(requests[0]!, late)
        expect(close).toHaveBeenCalledOnce()
        expect(connection.open()).toBe(second)
        const db = await currentDatabase(new IDBFactory())
        succeed(requests[1]!, db)
        expect(await second).toBe(db)
        db.close()
    })
    it('invalidates version changes and ignores an old close or error after a new opening', async () => {
        const { requests, open, connection } = controlledFactory()
        const first = connection.open()
        const old = await currentDatabase(new IDBFactory())
        const closeOld = vi.spyOn(old, 'close')
        succeed(requests[0]!, old)
        await first
        old.onversionchange!.call(old, new Event('versionchange') as IDBVersionChangeEvent)
        expect(closeOld).toHaveBeenCalledOnce()
        const second = connection.open()
        old.onclose!.call(old, new Event('close'))
        old.onerror!.call(old, new Event('error'))
        expect(connection.open()).toBe(second)
        const current = await currentDatabase(new IDBFactory())
        succeed(requests[1]!, current)
        expect(await second).toBe(current)
        expect(open).toHaveBeenCalledTimes(2)
        current.close()
    })
})
