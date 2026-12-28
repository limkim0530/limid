import { describe, expect, it, vi } from 'vitest'
import type { StorageChangeEvents } from './storage-changes'
import { createSyncClient } from './sync-client'

const idle = { running: false, results: {} }
const blocks = { settings: true, vocabulary: true, history: false }
function storageEvents() {
    const listeners = new Set<Parameters<StorageChangeEvents['addListener']>[0]>()
    const events: StorageChangeEvents = { addListener: (listener) => { listeners.add(listener) }, removeListener: (listener) => { listeners.delete(listener) } }
    return { events, listeners, emit: (changes: Record<string, unknown>, area = 'local') => { for (const listener of listeners) listener(changes, area) } }
}

describe('sync client', () => {
    it('sends the page requests and unwraps the state', async () => {
        const send = vi.fn(async (_request: unknown): Promise<unknown> => ({ version: 1, type: 'sync.state', payload: idle }))
        const client = createSyncClient(send, storageEvents().events)
        expect(await client.status()).toEqual(idle)
        await client.connect({ url: 'https://dav.example/', username: 'me', password: 'pw', blocks })
        await client.setBlocks(blocks)
        await client.run()
        await client.run('cloud')
        await client.setKeys({ on: true, passphrase: 'correct horse', replace: true })
        await client.setKeys({ on: false })
        await client.disconnect()
        expect(send.mock.calls.map(([request]) => request)).toEqual([
            { version: 1, type: 'sync.status' }, { version: 1, type: 'sync.connect', payload: { url: 'https://dav.example/', username: 'me', password: 'pw', blocks } },
            { version: 1, type: 'sync.blocks', payload: blocks }, { version: 1, type: 'sync.run' }, { version: 1, type: 'sync.run', prefer: 'cloud' },
            { version: 1, type: 'sync.keys', payload: { on: true, passphrase: 'correct horse', replace: true } }, { version: 1, type: 'sync.keys', payload: { on: false } }, { version: 1, type: 'sync.disconnect' },
        ])
    })

    it('rejects a public error, an unanswered request and an answer with a password', async () => {
        const answer = (value: unknown) => createSyncClient(async () => value, storageEvents().events).status()
        await expect(answer({ version: 1, type: 'error', payload: { error: { code: 'CONFIG_INVALID', reason: 'sync-address', message: 'no', retryable: false } } })).rejects.toMatchObject({ error: { reason: 'sync-address' } })
        await expect(answer(undefined)).rejects.toThrow()
        await expect(answer({ version: 1, type: 'sync.state', payload: { ...idle, connection: { url: 'https://dav.example/', username: 'me', password: 'pw', blocks, keys: false } } })).rejects.toThrow()
    })

    it('follows its own local key until it is stopped', () => {
        const { events, listeners, emit } = storageEvents(), listener = vi.fn()
        const stop = createSyncClient(async () => undefined, events).subscribe(listener)
        emit({ sync: {} })
        emit({ settings: {} })
        emit({ sync: {} }, 'session')
        expect(listener).toHaveBeenCalledOnce()
        stop()
        expect(listeners.size).toBe(0)
    })
})
