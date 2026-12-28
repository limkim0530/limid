import type { EncryptedKeys } from '@limid/contracts/backup-keys'
import type { SyncBlock, SyncBlockResult } from '@limid/contracts/sync'
import type { PassphraseKey } from '../../crypto/sealed-keys'
import { completion, promisify, upgradeDatabase, type DatabaseStep } from './indexeddb-database'

/**
 * What this device last had in common with the cloud, and the deletions not yet
 * sent there. A database of its own: losing it only means that the next sync
 * merges like a first one, and never deletes anything.
 */
export const SYNC_DATABASE_NAME = 'limid-sync'
const SYNC_DATABASE_VERSION = 1
/** By the version they start from; a published step stays for good. */
const syncDatabaseSteps: Record<number, DatabaseStep> = {}
const SYNCED_STORE = 'synced'
const DELETED_STORE = 'deleted'

/** `dedupeKey` and the `updatedAt` the entry had. */
export type DeletedEntry = readonly [key: string, updatedAt: number]
/** Both sides after a complete sync: while neither differs from this, there is nothing to do. */
export interface SeenState { etag: string; here: string; overflow: number; keys?: KeysStatus }
export type KeysStatus = Extract<SyncBlockResult, { status: 'done' }>['keys']
/** Opens the API keys in the cloud without asking for the passphrase again. */
export interface KeyVault extends PassphraseKey {
    /** What both sides had after the last sync, encrypted as in the cloud. */
    synced?: EncryptedKeys | undefined
    /** Salt of the keys in the cloud that this device is about to replace. */
    replaces?: string | undefined
}
interface DeletionRow { id: number; block: SyncBlock; entries: DeletedEntry[] }

export interface SyncStateStore {
    /** `synced` is undefined before the first sync of this block; `deletionIds` go back into `save` once they are in the cloud. */
    read(block: SyncBlock): Promise<{ synced: unknown; deleted: Map<string, number>; deletionIds: number[] }>
    /** `seen` belongs to a complete sync and is forgotten by any other call. */
    save(block: SyncBlock, synced: unknown, complete?: { deletionIds?: readonly number[]; seen?: SeenState | undefined }): Promise<void>
    seen(block: SyncBlock): Promise<SeenState | undefined>
    vault(): Promise<KeyVault | undefined>
    saveVault(vault: KeyVault | undefined): Promise<void>
    recordDeleted(block: SyncBlock, entries: DeletedEntry[]): Promise<void>
    /** Forgets one block, or everything. */
    clear(block?: SyncBlock): Promise<void>
}

export function createIndexedDbSyncState(factory: IDBFactory = indexedDB, name = SYNC_DATABASE_NAME): SyncStateStore {
    let database: Promise<IDBDatabase> | undefined
    const open = (): Promise<IDBDatabase> => database ??= new Promise<IDBDatabase>((resolve, reject) => {
        const request = factory.open(name, SYNC_DATABASE_VERSION)
        request.onupgradeneeded = (event) => {
            void upgradeDatabase(request, event, {
                version: SYNC_DATABASE_VERSION, steps: syncDatabaseSteps,
                create: (db) => {
                    db.createObjectStore(SYNCED_STORE)
                    db.createObjectStore(DELETED_STORE, { keyPath: 'id', autoIncrement: true })
                },
            })
        }
        request.onsuccess = () => {
            const db = request.result
            const release = (): void => { database = undefined }
            db.onversionchange = () => { db.close(); release() }
            db.onclose = release
            resolve(db)
        }
        request.onerror = () => {
            database = undefined
            reject(request.error ?? new Error('The sync state could not be opened'))
        }
    })
    const write = async (operation: (synced: IDBObjectStore, deleted: IDBObjectStore) => void | Promise<void>): Promise<void> => {
        const transaction = (await open()).transaction([SYNCED_STORE, DELETED_STORE], 'readwrite')
        const done = completion(transaction)
        done.catch(() => undefined)
        try {
            await operation(transaction.objectStore(SYNCED_STORE), transaction.objectStore(DELETED_STORE))
        } catch (error) {
            transaction.abort()
            throw error
        }
        await done
    }
    const rows = async (store: IDBObjectStore, block: SyncBlock): Promise<DeletionRow[]> =>
        (await promisify(store.getAll() as IDBRequest<DeletionRow[]>)).filter((row) => row.block === block)

    const VAULT_KEY = 'keys'
    const seenKey = (block: SyncBlock): string => `${block}.seen`
    return {
        async read(block) {
            const transaction = (await open()).transaction([SYNCED_STORE, DELETED_STORE], 'readonly')
            const [synced, deletions] = await Promise.all([promisify<unknown>(transaction.objectStore(SYNCED_STORE).get(block)), rows(transaction.objectStore(DELETED_STORE), block)])
            return { synced, deleted: new Map(deletions.flatMap((row) => row.entries)), deletionIds: deletions.map((row) => row.id) }
        },
        seen: async (block) => promisify((await open()).transaction(SYNCED_STORE, 'readonly').objectStore(SYNCED_STORE).get(seenKey(block)) as IDBRequest<SeenState | undefined>),
        save: (block, synced, { deletionIds = [], seen } = {}) => write((store, deleted) => {
            store.put(synced, block)
            if (seen) store.put(seen, seenKey(block))
            else store.delete(seenKey(block))
            for (const id of deletionIds) deleted.delete(id)
        }),
        vault: async () => promisify((await open()).transaction(SYNCED_STORE, 'readonly').objectStore(SYNCED_STORE).get(VAULT_KEY) as IDBRequest<KeyVault | undefined>),
        saveVault: (vault) => write((store) => { if (vault) store.put(vault, VAULT_KEY); else store.delete(VAULT_KEY) }),
        recordDeleted: (block, entries) => write((_synced, deleted) => { deleted.add({ block, entries }) }),
        clear: (block) => write(async (synced, deleted) => {
            if (block === undefined) {
                synced.clear()
                deleted.clear()
                return
            }
            synced.delete(block)
            synced.delete(seenKey(block))
            if (block === 'settings') synced.delete(VAULT_KEY)
            for (const row of await rows(deleted, block)) deleted.delete(row.id)
        }),
    }
}
