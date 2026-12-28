/**
 * The one IndexedDB database the Service Worker owns. Both repositories share this connection;
 * each keeps its own serial queue.
 *
 * An empty database is initialized and an older published one is upgraded. Any other must already have the complete
 * current metadata; no rows or indexes are repaired.
 */
export const DATABASE_NAME = 'limid'
export const DATABASE_VERSION = 3

export const HISTORY_STORE = 'history'
export const VOCABULARY_STORE = 'vocabulary'
/** `[updatedAt, id]` index used for newest-first paging in both stores. */
export const BY_UPDATED_INDEX = 'updatedAt_id'
/** Unique dedupe-key index in both stores. */
export const BY_DEDUPE_INDEX = 'dedupeKey'
/** History-only numeric prefix, because IndexedDB cannot index booleans. */
export const BY_FAVORITE_UPDATED_INDEX = 'favorite_updatedAt_id'

export interface DatabaseConnection {
    open(): Promise<IDBDatabase>
}

/** One write transaction of the sync, in line with a repository's other operations. */
export interface ExclusiveWrites {
    exclusive<T extends { changed: boolean }>(operation: (store: IDBObjectStore) => Promise<T>): Promise<T>
}

export interface DatabaseConnectionOptions {
    indexedDB?: IDBFactory
    databaseName?: string
    onUpgradeFailed?: (error: unknown) => void
}

/** Brings a database to the next version. It may only wait for requests of this transaction: anything else lets the browser commit halfway. */
export type DatabaseStep = (db: IDBDatabase, transaction: IDBTransaction) => void | Promise<void>
/** By the version they start from; a published step stays for good. */
export const databaseSteps: Record<number, DatabaseStep> = {}

/**
 * Creates or upgrades a database in the one transaction the browser gives for
 * it: when anything fails, everything is as it was and the next open tries again.
 */
export async function upgradeDatabase(request: IDBOpenDBRequest, { oldVersion }: IDBVersionChangeEvent, { version, create, steps, check, onFailed }: {
    version: number
    create: (db: IDBDatabase) => void
    steps: Record<number, DatabaseStep>
    check?: (db: IDBDatabase, transaction: IDBTransaction) => void
    onFailed?: ((error: unknown) => void) | undefined
}): Promise<void> {
    const { result: db, transaction } = request
    if (!transaction) return
    try {
        if (oldVersion === 0) create(db)
        else for (let from = oldVersion; from < version; from++) {
            const step = steps[from]
            if (!step) throw new Error('No upgrade from this version')
            await step(db, transaction)
        }
        check?.(db, transaction)
    } catch (error) {
        onFailed?.(error)
        try {
            transaction.abort()
        } catch {
            // A request that failed has ended it already.
        }
    }
}

function createCurrentSchema(db: IDBDatabase): void {
    for (const name of [HISTORY_STORE, VOCABULARY_STORE]) {
        const store = db.createObjectStore(name, { keyPath: 'id' })
        store.createIndex(BY_UPDATED_INDEX, ['updatedAt', 'id'])
        store.createIndex(BY_DEDUPE_INDEX, 'dedupeKey', { unique: true })
        if (name === HISTORY_STORE) store.createIndex(BY_FAVORITE_UPDATED_INDEX, ['favoriteKey', 'updatedAt', 'id'])
    }
}

function sameKeyPath(actual: string | string[] | null, expected: string | string[]): boolean {
    return typeof expected === 'string' ? actual === expected
        : Array.isArray(actual) && actual.length === expected.length && actual.every((part, index) => part === expected[index])
}

/** Metadata only: no requests read, write, count or traverse stored rows. */
function validateCurrentSchema(db: IDBDatabase, upgrade?: IDBTransaction): void {
    if (db.version !== DATABASE_VERSION || db.objectStoreNames.length !== 2
        || !db.objectStoreNames.contains(HISTORY_STORE) || !db.objectStoreNames.contains(VOCABULARY_STORE)) {
        throw new Error('Invalid current database stores')
    }
    const transaction = upgrade ?? db.transaction([HISTORY_STORE, VOCABULARY_STORE], 'readonly')
    try {
        for (const name of [HISTORY_STORE, VOCABULARY_STORE]) {
            const store = transaction.objectStore(name)
            const definitions = [
                { name: BY_UPDATED_INDEX, keyPath: ['updatedAt', 'id'], unique: false },
                { name: BY_DEDUPE_INDEX, keyPath: 'dedupeKey', unique: true },
                ...(name === HISTORY_STORE ? [{ name: BY_FAVORITE_UPDATED_INDEX, keyPath: ['favoriteKey', 'updatedAt', 'id'], unique: false }] : []),
            ]
            if (store.keyPath !== 'id' || store.autoIncrement || store.indexNames.length !== definitions.length) throw new Error('Invalid current database store')
            for (const definition of definitions) {
                const index = store.index(definition.name)
                if (!sameKeyPath(index.keyPath, definition.keyPath) || index.unique !== definition.unique || index.multiEntry) throw new Error('Invalid current database index')
            }
        }
    } catch (error) {
        transaction.abort()
        throw error
    }
}

/** Lazily opens the database once and reopens after the browser closes it. */
export function createDatabaseConnection(options: DatabaseConnectionOptions = {}): DatabaseConnection {
    const factory = options.indexedDB ?? globalThis.indexedDB
    const databaseName = options.databaseName ?? DATABASE_NAME
    let database: Promise<IDBDatabase> | undefined

    return {
        open() {
            if (database) return database
            let failed = false
            const opening = new Promise<IDBDatabase>((resolve, reject) => {
                const request = factory.open(databaseName, DATABASE_VERSION)
                request.onupgradeneeded = (event) => {
                    void upgradeDatabase(request, event, { version: DATABASE_VERSION, create: createCurrentSchema, steps: databaseSteps, check: validateCurrentSchema, onFailed: options.onUpgradeFailed })
                }
                request.onsuccess = () => {
                    const db = request.result
                    // A blocked open cannot be cancelled. Never keep its later successful connection.
                    if (failed) {
                        db.close()
                        return
                    }
                    try {
                        validateCurrentSchema(db)
                    } catch {
                        failed = true
                        db.close()
                        reject(new Error('IndexedDB current schema is invalid'))
                        return
                    }
                    const release = () => {
                        if (database === opening) database = undefined
                    }
                    // Release the connection when another context needs it; the next call reopens lazily.
                    db.onversionchange = () => {
                        db.close()
                        release()
                    }
                    db.onclose = release
                    db.onerror = () => {
                        db.close()
                        release()
                    }
                    resolve(db)
                }
                request.onerror = () => {
                    failed = true
                    reject(new Error('IndexedDB could not be opened'))
                }
                request.onblocked = () => {
                    failed = true
                    reject(new Error('IndexedDB open was blocked'))
                }
            })
            database = opening
            opening.catch(() => {
                if (database === opening) database = undefined
            })
            return opening
        },
    }
}

export function promisify<T>(request: IDBRequest<T>): Promise<T> {
    return new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'))
    })
}

export function completion(transaction: IDBTransaction): Promise<void> {
    return new Promise((resolve, reject) => {
        transaction.oncomplete = () => resolve()
        transaction.onerror = () => reject(transaction.error ?? new Error('IndexedDB transaction failed'))
        transaction.onabort = () => reject(transaction.error ?? new Error('IndexedDB transaction aborted'))
    })
}

/** Walk a cursor newest-first, stopping when the visitor returns false. */
export function walkCursor(request: IDBRequest<IDBCursorWithValue | null>, visit: (cursor: IDBCursorWithValue) => boolean): Promise<void> {
    return new Promise((resolve, reject) => {
        request.onerror = () => reject(request.error ?? new Error('IndexedDB cursor failed'))
        request.onsuccess = () => {
            const cursor = request.result
            try {
                if (!cursor || !visit(cursor)) {
                    resolve()
                    return
                }
                cursor.continue()
            } catch (error) {
                reject(error instanceof Error ? error : new Error('IndexedDB cursor visitor failed', { cause: error }))
            }
        }
    })
}

/** Lower-case hex SHA-256 of a UTF-8 string, injectable for Node tests. */
export type DigestLike = (algorithm: 'SHA-256', data: Uint8Array<ArrayBuffer>) => Promise<ArrayBuffer>

const defaultDigest: DigestLike = (algorithm, data) => crypto.subtle.digest(algorithm, data)

export async function sha256Hex(text: string, digest: DigestLike = defaultDigest): Promise<string> {
    const hash = await digest('SHA-256', new TextEncoder().encode(text))
    return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('')
}
