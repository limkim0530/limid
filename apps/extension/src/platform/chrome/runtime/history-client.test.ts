import { HISTORY_REVISION_KEY } from '@limid/contracts'
import { describe, expect, it, vi } from 'vitest'
import { createHistoryClient, type StorageChangeEvents } from './history-client'

const item = { outputRenderingFormat: 'inherit' as const, schemaVersion: 1, id: 'h1', dedupeKey: 'a'.repeat(64), createdAt: 1, updatedAt: 2, text: 'source', result: 'result', actionId: 'translate', actionName: 'Translate', providerId: 'p', providerName: 'Provider', modelId: 'm', sourceLanguage: 'auto', targetLanguage: 'zh-Hans', surface: 'workbench', favorite: true }

describe('history runtime client', () => {
    it('sends the current query and explicit star intent and strips private projections', async () => {
        const send = vi.fn().mockResolvedValueOnce({ version: 1, type: 'history.page', payload: { items: [{ ...item, favoriteKey: 1 }], truncated: false } }).mockResolvedValueOnce({ version: 1, type: 'history.favorite', payload: { item } }).mockResolvedValueOnce({ version: 1, type: 'history.favorite', payload: {} })
        const client = createHistoryClient(send)
        const query = { limit: 30, filter: 'favorites' as const, query: 'source', cursor: { updatedAt: 3, id: 'h2' } }
        expect((await client.list(query)).items[0]).toEqual(item)
        expect(await client.setFavorite('h1', false)).toEqual(item)
        expect(await client.setFavorite('deleted', true)).toBeUndefined()
        expect(send.mock.calls).toEqual([
            [{ version: 1, type: 'history.list', payload: query }],
            [{ version: 1, type: 'history.favorite.set', id: 'h1', favorite: false }],
            [{ version: 1, type: 'history.favorite.set', id: 'deleted', favorite: true }],
        ])
    })
    it('reads complete current statistics through stats and count', async () => {
        const send = vi.fn().mockResolvedValue({ version: 1, type: 'history.stats', payload: { count: 3, favoriteCount: 1 } })
        const client = createHistoryClient(send)
        expect(await client.stats()).toEqual({ count: 3, favoriteCount: 1 })
        expect(await client.count()).toBe(3)
    })
    it('rejects incomplete statistics and missing flags in page or star responses', async () => {
        const { favorite: _favorite, ...missing } = item
        const send = vi.fn().mockResolvedValueOnce({ version: 1, type: 'history.stats', payload: { count: 3 } })
            .mockResolvedValueOnce({ version: 1, type: 'history.stats', payload: { favoriteCount: 0 } })
            .mockResolvedValueOnce({ version: 1, type: 'history.page', payload: { items: [missing], truncated: false } })
            .mockResolvedValueOnce({ version: 1, type: 'history.favorite', payload: { item: missing } })
        const client = createHistoryClient(send)
        await expect(client.stats()).rejects.toMatchObject({ error: { reason: 'invalid-response' } })
        await expect(client.count()).rejects.toMatchObject({ error: { reason: 'invalid-response' } })
        await expect(client.list({ limit: 10 })).rejects.toMatchObject({ error: { reason: 'invalid-response' } })
        await expect(client.setFavorite('h1', false)).rejects.toMatchObject({ error: { reason: 'invalid-response' } })
    })
    it.each(['star', 'delete', 'clear', 'list', 'stats'])('rejects a valid response with the wrong type for %s', async (operation) => {
        const send = vi.fn().mockResolvedValue({ version: 1, type: 'history.page', payload: { items: [], truncated: false } })
        const client = createHistoryClient(send)
        if (operation === 'list') send.mockResolvedValue({ version: 1, type: 'ok' })
        const result = operation === 'star' ? client.setFavorite('h1', true) : operation === 'delete' ? client.remove('h1') : operation === 'clear' ? client.clear() : operation === 'list' ? client.list({ limit: 30 }) : client.stats()
        await expect(result).rejects.toMatchObject({ error: { reason: 'invalid-response' } })
    })
    it('rejects malformed statistics and propagates safe repository errors', async () => {
        const send = vi.fn().mockResolvedValueOnce({ version: 1, type: 'history.stats', payload: { count: 1, favoriteCount: 2 } }).mockResolvedValueOnce({ version: 1, type: 'error', payload: { error: { code: 'STORAGE_FAILED', reason: 'history-failed', message: 'History failed.', retryable: true } } })
        const client = createHistoryClient(send)
        await expect(client.stats()).rejects.toMatchObject({ error: { reason: 'invalid-response' } })
        await expect(client.setFavorite('h1', true)).rejects.toMatchObject({ error: { code: 'STORAGE_FAILED', reason: 'history-failed' } })
    })
    it('subscribes only to the session revision and removes the same listener', () => {
        let listener: Parameters<StorageChangeEvents['addListener']>[0] | undefined
        const events = { addListener: vi.fn((callback: Parameters<StorageChangeEvents['addListener']>[0]) => { listener = callback }), removeListener: vi.fn() } satisfies StorageChangeEvents
        const refresh = vi.fn()
        const unsubscribe = createHistoryClient(vi.fn(), events).subscribe(refresh)
        listener!({ [HISTORY_REVISION_KEY]: { newValue: 'a' } }, 'local')
        listener!({ other: { newValue: 'b' } }, 'session')
        listener!({ [HISTORY_REVISION_KEY]: { newValue: 'a' } }, 'session')
        listener!({ [HISTORY_REVISION_KEY]: { newValue: 'b' } }, 'session')
        expect(refresh).toHaveBeenCalledTimes(2)
        unsubscribe()
        expect(events.removeListener).toHaveBeenCalledWith(listener)
    })
})
