import {
    historyItemV1Schema,
    HISTORY_MAX_ITEMS,
    HISTORY_SCAN_LIMIT,
    type HistoryCursor,
    type HistoryImportResult,
    type HistoryItemV1,
    type HistoryListQuery,
    type HistoryPage,
    type HistoryStats,
    type NewHistoryEntry,
} from '@limid/contracts'
import { TranslationError } from '@limid/core'
import { historyRetentionBudget, mergeHistoryDecision } from '@limid/core/history'
import { matchesActionName } from '../../../i18n/action-names'
import { historyDedupeKey, sameHistoryIdentity, type DedupeKeyParts, type DigestLike } from './history-dedupe-key'
import { readStoredHistoryItem, toStoredHistoryItem } from './stored-history-item'
import {
    BY_DEDUPE_INDEX, BY_FAVORITE_UPDATED_INDEX, BY_UPDATED_INDEX, createDatabaseConnection, HISTORY_STORE, promisify, walkCursor,
    type DatabaseConnection, type ExclusiveWrites,
} from './indexeddb-database'

/** Worker-owned history. Every read and write enters the same serial queue. */
export interface HistoryRepository {
    record(entry: NewHistoryEntry, options: { maxItems: number }): Promise<HistoryItemV1>
    /** One atomic batch: result recency and star union merge independently, followed by ordinary pruning. */
    importMany(items: HistoryItemV1[], options: { maxItems: number }): Promise<HistoryImportResult>
    list(query: HistoryListQuery): Promise<HistoryPage>
    stats(): Promise<HistoryStats>
    count(): Promise<number>
    setFavorite(id: string, favorite: boolean): Promise<{ item?: HistoryItemV1; changed: boolean }>
    /** Internal change flags let the handler avoid notifications for no-ops. */
    remove(id: string): Promise<boolean>
    clear(): Promise<boolean>
}

export const DEFAULT_HISTORY_SCAN_LIMIT = HISTORY_SCAN_LIMIT

export interface IndexedDbHistoryRepositoryOptions {
    connection?: DatabaseConnection
    indexedDB?: IDBFactory
    databaseName?: string
    createId?: () => string
    digest?: DigestLike
    now?: () => number
    scanLimit?: number
}

/** One row with the same key, validated and compared in the caller's write transaction. */
async function findHistoryIdentity(store: IDBObjectStore, parts: DedupeKeyParts, key: string): Promise<HistoryItemV1 | undefined> {
    const raw: unknown = await promisify(store.index(BY_DEDUPE_INDEX).get(key))
    if (raw === undefined) return undefined
    const item = readStoredHistoryItem(raw)
    if (!sameHistoryIdentity(item, parts)) throw new Error('History key is occupied by another identity')
    return item
}

function favoriteRange(favoriteKey: 0 | 1): IDBKeyRange {
    return IDBKeyRange.bound([favoriteKey], [favoriteKey + 1], false, true)
}

async function favoriteCount(store: IDBObjectStore): Promise<number> {
    return promisify(store.index(BY_FAVORITE_UPDATED_INDEX).count(favoriteRange(1)))
}

function matches(item: HistoryItemV1, needle: string): boolean {
    return item.text.toLowerCase().includes(needle) || item.result.toLowerCase().includes(needle) || matchesActionName(item.actionId, item.actionName, needle)
}

/** Delete only ordinary rows, oldest first, in the caller's write transaction. */
async function prune(store: IDBObjectStore, maxItems: number, keep?: string): Promise<number> {
    const stars = await favoriteCount(store)
    const { ordinaryBudget } = historyRetentionBudget(maxItems, stars)
    const index = store.index(BY_FAVORITE_UPDATED_INDEX)
    let excess = await promisify(index.count(favoriteRange(0))) - ordinaryBudget
    let pruned = 0
    if (excess <= 0) return pruned
    await walkCursor(index.openCursor(favoriteRange(0), 'next'), (cursor) => {
        if (excess <= 0) return false
        const item = readStoredHistoryItem(cursor.value)
        if (item.id !== keep) {
            cursor.delete()
            excess -= 1
            pruned += 1
        }
        return true
    })
    return pruned
}

/** Await commit on success, and finish aborting before letting the serial queue continue after a failure. */
async function write<T>(db: IDBDatabase, operation: (store: IDBObjectStore) => Promise<T>): Promise<T> {
    const transaction = db.transaction(HISTORY_STORE, 'readwrite')
    // An error event precedes abort. The queue must wait for the terminal event, including before its next digest.
    const done = new Promise<void>((resolve, reject) => {
        transaction.oncomplete = () => resolve()
        transaction.onabort = () => reject(transaction.error ?? new Error('History transaction aborted'))
    })
    void done.catch(() => undefined)
    try {
        const result = await operation(transaction.objectStore(HISTORY_STORE))
        await done
        return result
    } catch (error) {
        try { transaction.abort() } catch { /* Already completed or aborting. */ }
        await done.catch(() => undefined)
        throw error
    }
}

export function createIndexedDbHistoryRepository(options: IndexedDbHistoryRepositoryOptions = {}): HistoryRepository & ExclusiveWrites {
    const connection = options.connection ?? createDatabaseConnection({
        ...(options.indexedDB ? { indexedDB: options.indexedDB } : {}),
        ...(options.databaseName ? { databaseName: options.databaseName } : {}),
    })
    const createId = options.createId ?? (() => crypto.randomUUID())
    const now = options.now ?? Date.now
    const scanLimit = options.scanLimit ?? DEFAULT_HISTORY_SCAN_LIMIT
    let tail: Promise<unknown> = Promise.resolve()
    const run = <T>(message: string, operation: () => Promise<T>): Promise<T> => {
        const result = tail.then(operation).catch((cause: unknown) => {
            throw cause instanceof TranslationError ? cause : new TranslationError('STORAGE_FAILED', message, { cause, reason: 'history-failed' })
        })
        tail = result.then(() => undefined, () => undefined)
        return result
    }
    const unusedId = async (store: IDBObjectStore, preferred?: string): Promise<string> => {
        if (preferred !== undefined && await promisify(store.getKey(preferred)) === undefined) return preferred
        for (let attempt = 0; attempt < 8; attempt++) {
            const id = createId()
            if (await promisify(store.getKey(id)) === undefined) return id
        }
        throw new Error('Could not allocate a history id')
    }
    const stats = () => run('History could not be read.', async () => {
        const db = await connection.open()
        const store = db.transaction(HISTORY_STORE, 'readonly').objectStore(HISTORY_STORE)
        const [count, stars] = await Promise.all([promisify(store.count()), favoriteCount(store)])
        return { count, favoriteCount: stars }
    })

    return {
        record: (entry, { maxItems }) => run('History could not be saved.', async () => {
            const key = await historyDedupeKey(entry, options.digest)
            const db = await connection.open()
            return write(db, async (store) => {
                const existing = await findHistoryIdentity(store, entry, key)
                const { ordinaryBudget } = historyRetentionBudget(maxItems, await favoriteCount(store))
                if (!existing?.favorite && ordinaryBudget === 0) {
                    throw new TranslationError('STORAGE_FAILED', 'History retention is filled by starred entries.', { reason: 'history-capacity', retryable: false })
                }
                const timestamp = now()
                const item = toStoredHistoryItem({
                    ...entry,
                    schemaVersion: 1,
                    id: existing?.id ?? await unusedId(store),
                    dedupeKey: key,
                    createdAt: existing?.createdAt ?? timestamp,
                    updatedAt: timestamp,
                    favorite: existing ? existing.favorite : false,
                })
                await promisify(store.put(item))
                await prune(store, maxItems, item.id)
                return readStoredHistoryItem(item)
            })
        }),

        importMany: (items, { maxItems }) => run('History could not be imported.', async () => {
            // Digest and file validation must precede the transaction.
            const keyed = await Promise.all(items.map(async (raw) => {
                const item = historyItemV1Schema.parse(raw)
                return { item, key: await historyDedupeKey(item, options.digest) }
            }))
            const db = await connection.open()
            return write(db, async (store) => {
                let stars = await favoriteCount(store)
                const result: HistoryImportResult = { added: 0, updated: 0, skipped: 0, overflow: 0, pruned: 0 }
                for (const { item, key } of keyed) {
                    const existing = await findHistoryIdentity(store, item, key)
                    if (existing) {
                        const decision = mergeHistoryDecision(existing, item)
                        if (!decision.changed) {
                            result.skipped += 1
                            continue
                        }
                        const next = decision.source === 'incoming'
                            ? { ...item, id: existing.id, createdAt: Math.min(existing.createdAt, item.createdAt), dedupeKey: key, favorite: decision.favorite }
                            : { ...existing, favorite: decision.favorite }
                        await promisify(store.put(toStoredHistoryItem(next)))
                        if (decision.favorite && !existing.favorite) stars += 1
                        result.updated += 1
                        continue
                    }
                    if ((item.favorite && stars >= HISTORY_MAX_ITEMS)
                        || (!item.favorite && historyRetentionBudget(maxItems, stars).ordinaryBudget === 0)) {
                        result.overflow += 1
                        continue
                    }
                    await promisify(store.put(toStoredHistoryItem({ ...item, id: await unusedId(store, item.id), dedupeKey: key })))
                    if (item.favorite) stars += 1
                    result.added += 1
                }
                result.pruned = await prune(store, maxItems)
                return result
            })
        }),

        list: (query) => run('History could not be read.', async () => {
            const db = await connection.open()
            const store = db.transaction(HISTORY_STORE, 'readonly').objectStore(HISTORY_STORE)
            const favorites = query.filter === 'favorites'
            const index = store.index(favorites ? BY_FAVORITE_UPDATED_INDEX : BY_UPDATED_INDEX)
            const range = favorites
                ? query.cursor ? IDBKeyRange.bound([1], [1, query.cursor.updatedAt, query.cursor.id], false, true) : favoriteRange(1)
                : query.cursor ? IDBKeyRange.upperBound([query.cursor.updatedAt, query.cursor.id], true) : null
            const needle = (query.query ?? '').trim().toLowerCase()
            const items: HistoryItemV1[] = []
            let scanned = 0
            let lastScanned: HistoryCursor | undefined
            let hasMore = false
            let truncated = false
            await walkCursor(index.openCursor(range, 'prev'), (cursor) => {
                const full = items.length >= query.limit
                const exhausted = needle !== '' && scanned >= scanLimit
                if (full || exhausted) {
                    hasMore = true
                    truncated = exhausted && !full
                    return false
                }
                const key = cursor.key as (string | number)[]
                const offset = favorites ? 1 : 0
                lastScanned = { updatedAt: key[offset] as number, id: key[offset + 1] as string }
                const item = readStoredHistoryItem(cursor.value)
                scanned += 1
                if (needle === '' || matches(item, needle)) items.push(item)
                return true
            })
            return { items, truncated, ...(hasMore && lastScanned ? { nextCursor: lastScanned } : {}) }
        }),

        stats,
        count: async () => (await stats()).count,
        setFavorite: (id, favorite) => run('History could not be updated.', async () => {
            const db = await connection.open()
            return write(db, async (store) => {
                const raw: unknown = await promisify(store.get(id))
                if (raw === undefined) return { changed: false }
                const item = readStoredHistoryItem(raw)
                if (item.favorite === favorite) return { item, changed: false }
                const next = toStoredHistoryItem({ ...item, favorite })
                await promisify(store.put(next))
                return { item: readStoredHistoryItem(next), changed: true }
            })
        }),
        remove: (id) => run('History could not be updated.', async () => {
            const db = await connection.open()
            return write(db, async (store) => {
                if (await promisify(store.getKey(id)) === undefined) return false
                await promisify(store.delete(id))
                return true
            })
        }),
        clear: () => run('History could not be cleared.', async () => {
            const db = await connection.open()
            return write(db, async (store) => {
                if (await promisify(store.count()) === 0) return false
                await promisify(store.clear())
                return true
            })
        }),
        exclusive: (operation) => run('History could not be synced.', async () => write(await connection.open(), operation)),
    }
}
