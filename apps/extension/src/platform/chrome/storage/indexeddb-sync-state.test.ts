import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { describe, expect, it } from 'vitest'
import { promisify } from './indexeddb-database'
import { createIndexedDbSyncState } from './indexeddb-sync-state'

describe('state of the sync from another version', () => {
    it('opens the first published one, written out here; do not change it', async () => {
        const factory = new IDBFactory(), request = factory.open('limid-sync', 1)
        request.onupgradeneeded = () => {
            const synced = request.result.createObjectStore('synced')
            synced.put([['a'.repeat(64), 5, true]], 'history')
            synced.put({ etag: '"1"', here: 'f', overflow: 0 }, 'history.seen')
            synced.put({ key: 'k', salt: 's', iterations: 600_000 }, 'keys')
            request.result.createObjectStore('deleted', { keyPath: 'id', autoIncrement: true }).add({ block: 'history', entries: [['b'.repeat(64), 6]] })
        }
        ;(await promisify(request)).close()
        const state = createIndexedDbSyncState(factory)
        expect(await state.read('history')).toEqual({ synced: [['a'.repeat(64), 5, true]], deleted: new Map([['b'.repeat(64), 6]]), deletionIds: [1] })
        expect(await state.seen('history')).toEqual({ etag: '"1"', here: 'f', overflow: 0 })
        expect(await state.vault()).toEqual({ key: 'k', salt: 's', iterations: 600_000 })
    })
})
