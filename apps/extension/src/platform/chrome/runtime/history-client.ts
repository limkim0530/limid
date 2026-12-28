import { HISTORY_REVISION_KEY, historyResponseSchema, type HistoryItemV1, type HistoryListQuery, type HistoryPage, type HistoryRequest, type HistoryStats } from '@limid/contracts'
import { invalidResponse, RequestError } from './request-error'

/**
 * Extension-page client for the worker's `history.*` requests. Content
 * scripts must never import this: the worker rejects their sender anyway.
 */
export interface HistoryClient {
    list(query: HistoryListQuery): Promise<HistoryPage>
    stats(): Promise<HistoryStats>
    count(): Promise<number>
    setFavorite(id: string, favorite: boolean): Promise<HistoryItemV1 | undefined>
    remove(id: string): Promise<void>
    clear(): Promise<void>
    /** Fires whenever the worker reports a history change, from any window. */
    subscribe(listener: () => void): () => void
}

export interface StorageChangeEvents {
    addListener(callback: (changes: Record<string, unknown>, areaName: string) => void): void
    removeListener(callback: (changes: Record<string, unknown>, areaName: string) => void): void
}

export function createHistoryClient(send: (request: HistoryRequest) => Promise<unknown>, events?: StorageChangeEvents): HistoryClient {
    const call = async (request: HistoryRequest) => {
        const parsed = historyResponseSchema.safeParse(await send(request))
        if (!parsed.success) throw invalidResponse('The history service returned an invalid response.')
        if (parsed.data.type === 'error') throw new RequestError(parsed.data.payload.error)
        return parsed.data
    }
    const stats = async () => {
        const response = await call({ version: 1, type: 'history.stats' })
        if (response.type !== 'history.stats') throw invalidResponse('Unexpected history response.')
        return response.payload
    }
    return {
        async list(query) {
            const response = await call({ version: 1, type: 'history.list', payload: query })
            if (response.type !== 'history.page') throw invalidResponse('Unexpected history response.')
            return response.payload
        },
        stats,
        async count() {
            return (await stats()).count
        },
        async setFavorite(id, favorite) {
            const response = await call({ version: 1, type: 'history.favorite.set', id, favorite })
            if (response.type !== 'history.favorite') throw invalidResponse('Unexpected history response.')
            return response.payload.item
        },
        async remove(id) {
            const response = await call({ version: 1, type: 'history.delete', id })
            if (response.type !== 'ok') throw invalidResponse('Unexpected history response.')
        },
        async clear() {
            const response = await call({ version: 1, type: 'history.clear' })
            if (response.type !== 'ok') throw invalidResponse('Unexpected history response.')
        },
        subscribe(listener) {
            const source = events ?? chrome.storage.onChanged
            const onChanged = (changes: Record<string, unknown>, areaName: string): void => {
                if (areaName === 'session' && HISTORY_REVISION_KEY in changes) listener()
            }
            source.addListener(onChanged)
            return () => source.removeListener(onChanged)
        },
    }
}
