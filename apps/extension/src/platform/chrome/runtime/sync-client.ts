import { SYNC_STORAGE_KEY, syncResponseSchema, type SyncBlocks, type SyncRequest, type SyncState } from '@limid/contracts/sync'
import type { StorageChangeEvents } from './storage-changes'
import { invalidResponse, RequestError } from './request-error'

export type SyncKeysChoice = Extract<SyncRequest, { type: 'sync.keys' }>['payload']
export interface SyncConnection { url: string; username: string; password?: string; blocks: SyncBlocks }

/** Settings page only; every call answers with the state after it. */
export interface SyncClient {
    status: () => Promise<SyncState>
    connect: (connection: SyncConnection) => Promise<SyncState>
    setBlocks: (blocks: SyncBlocks) => Promise<SyncState>
    /** Turning them on runs a sync. */
    setKeys: (keys: SyncKeysChoice) => Promise<SyncState>
    run: (prefer?: 'local' | 'cloud') => Promise<SyncState>
    disconnect: () => Promise<SyncState>
    /** Fires when a run ended or the connection changed, also from another page. */
    subscribe: (listener: () => void) => () => void
}

export function createSyncClient(send: (request: SyncRequest) => Promise<unknown>, events: StorageChangeEvents = chrome.storage.onChanged): SyncClient {
    const call = async (request: SyncRequest): Promise<SyncState> => {
        const parsed = syncResponseSchema.safeParse(await send(request))
        if (!parsed.success) throw invalidResponse('The sync returned an invalid response.')
        if (parsed.data.type === 'error') throw new RequestError(parsed.data.payload.error)
        return parsed.data.payload
    }
    return {
        status: () => call({ version: 1, type: 'sync.status' }),
        connect: (payload) => call({ version: 1, type: 'sync.connect', payload }),
        setBlocks: (payload) => call({ version: 1, type: 'sync.blocks', payload }),
        setKeys: (payload) => call({ version: 1, type: 'sync.keys', payload }),
        run: (prefer) => call({ version: 1, type: 'sync.run', ...(prefer === undefined ? {} : { prefer }) }),
        disconnect: () => call({ version: 1, type: 'sync.disconnect' }),
        subscribe(listener) {
            const changed = (changes: Record<string, unknown>, area: string): void => { if (area === 'local' && SYNC_STORAGE_KEY in changes) listener() }
            events.addListener(changed)
            return () => events.removeListener(changed)
        },
    }
}
