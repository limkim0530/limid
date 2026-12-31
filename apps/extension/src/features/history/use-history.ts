import { MAX_HISTORY_QUERY_LENGTH, type HistoryCursor, type HistoryFilter, type HistoryItemV1 } from '@limid/contracts'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { HistoryClient } from '../../platform/chrome/runtime/history-client'
import { readPages } from '../workbench/read-pages'

export interface HistoryViewState {
    items: HistoryItemV1[]
    nextCursor?: HistoryCursor
    truncated: boolean
    loading: boolean
    writing: boolean
    error?: unknown
    operationError?: unknown
    query: string
    filter: HistoryFilter
    count?: number
    favoriteCount?: number
}

export const HISTORY_PAGE_SIZE = 30
const SEARCH_DEBOUNCE_MS = 200

/** Intent changes and writes invalidate reads synchronously; writes always end with a fresh read of the pages on screen. */
export function useHistory(client: HistoryClient, options: { pageSize?: number } = {}) {
    const pageSize = options.pageSize ?? HISTORY_PAGE_SIZE
    const [state, setState] = useState<HistoryViewState>({ items: [], truncated: false, loading: true, writing: false, query: '', filter: 'all' })
    const stateRef = useRef(state)
    const generation = useRef(0)
    const lifecycle = useRef(0)
    const active = useRef(false)
    const clientRef = useRef(client)
    const pageSizeRef = useRef(pageSize)
    clientRef.current = client
    pageSizeRef.current = pageSize
    const queryRef = useRef('')
    const filterRef = useRef<HistoryFilter>('all')
    const reading = useRef(false)
    const writing = useRef(false)
    const hasSnapshot = useRef(false)
    /** Pages on screen. A refresh reads as many again, so that rows added with "Load more" stay. */
    const pages = useRef(1)
    const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
    const owns = useCallback(() => active.current && clientRef.current === client && pageSizeRef.current === pageSize, [client, pageSize])
    const publish = useCallback((next: HistoryViewState) => {
        stateRef.current = next
        setState(next)
    }, [])
    const cancelTimer = useCallback(() => {
        clearTimeout(timer.current)
        timer.current = undefined
    }, [])
    const invalidate = useCallback((clearItems = false) => {
        generation.current += 1
        reading.current = false
        hasSnapshot.current = false
        if (clearItems) pages.current = 1
        cancelTimer()
        const { nextCursor: _cursor, error: _error, ...previous } = stateRef.current
        publish({ ...previous, items: clearItems ? [] : previous.items, truncated: false, loading: true, writing: writing.current, query: queryRef.current, filter: filterRef.current })
    }, [cancelTimer, publish])

    const load = useCallback(async (cursor?: HistoryCursor, silent = false): Promise<void> => {
        if (!owns() || writing.current) return
        const token = ++generation.current
        const owner = lifecycle.current
        const query = queryRef.current
        const filter = filterRef.current
        reading.current = true
        if (!silent) publish({ ...stateRef.current, loading: true })
        const current = () => owns() && owner === lifecycle.current && token === generation.current
            && query === queryRef.current && filter === filterRef.current
            && (!cursor || (stateRef.current.nextCursor?.id === cursor.id && stateRef.current.nextCursor.updatedAt === cursor.updatedAt))
        try {
            const [page, stats] = await Promise.all([
                readPages((from: HistoryCursor | undefined) => client.list({ limit: pageSize, filter, ...(from ? { cursor: from } : {}), ...(query ? { query } : {}) }), cursor, cursor ? 1 : pages.current, current),
                client.stats(),
            ])
            if (!current()) return
            const previous = stateRef.current
            const items = cursor ? [...previous.items] : []
            const seen = new Set(items.map((item) => item.id))
            for (const item of page.items) {
                if (seen.has(item.id)) continue
                seen.add(item.id)
                items.push(item)
            }
            hasSnapshot.current = true
            pages.current = cursor ? pages.current + 1 : page.pages
            publish({
                items, ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
                truncated: page.truncated, loading: false, writing: false, query, filter,
                count: stats.count, favoriteCount: stats.favoriteCount,
                ...(previous.operationError === undefined ? {} : { operationError: previous.operationError }),
            })
        } catch (error) {
            if (!current()) return
            hasSnapshot.current = false
            const { count: _count, favoriteCount: _favoriteCount, ...previous } = stateRef.current
            publish({ ...previous, loading: false, error: error ?? new Error('Could not load history.') })
        } finally {
            if (owns() && owner === lifecycle.current && token === generation.current) reading.current = false
        }
    }, [client, pageSize, owns, publish])
    const reload = useCallback(async () => {
        if (!owns()) return
        invalidate()
        await load()
    }, [invalidate, load, owns])
    const recover = useCallback(() => {
        if (!owns() || reading.current || writing.current || timer.current !== undefined) return
        // Automatic activation shares the read lock and never interrupts an explicit intent.
        if (hasSnapshot.current && stateRef.current.error === undefined) void load(undefined, true)
        else void reload()
    }, [load, owns, reload])

    useEffect(() => {
        active.current = true
        const owner = ++lifecycle.current
        writing.current = false
        reading.current = false
        hasSnapshot.current = false
        pages.current = 1
        publish({ items: [], truncated: false, loading: true, writing: false, query: queryRef.current, filter: filterRef.current })
        void reload()
        const unsubscribe = client.subscribe(() => { void reload() })
        const onFocus = recover
        const onVisibility = () => { if (document.visibilityState === 'visible') recover() }
        window.addEventListener('focus', onFocus)
        document.addEventListener('visibilitychange', onVisibility)
        return () => {
            unsubscribe()
            window.removeEventListener('focus', onFocus)
            document.removeEventListener('visibilitychange', onVisibility)
            if (lifecycle.current === owner) {
                active.current = false
                lifecycle.current += 1
                generation.current += 1
                reading.current = false
                writing.current = false
                hasSnapshot.current = false
                cancelTimer()
            }
        }
    }, [client, reload, recover, cancelTimer, publish])

    const search = useCallback((raw: string) => {
        if (!owns()) return
        queryRef.current = raw.slice(0, MAX_HISTORY_QUERY_LENGTH)
        invalidate(true)
        if (writing.current) return
        timer.current = setTimeout(() => {
            timer.current = undefined
            void load()
        }, SEARCH_DEBOUNCE_MS)
    }, [invalidate, load, owns])
    const setFilter = useCallback((filter: HistoryFilter) => {
        if (!owns() || filter === filterRef.current) return
        filterRef.current = filter
        invalidate(true)
        void load()
    }, [invalidate, load, owns])
    const loadMore = useCallback(() => {
        const view = stateRef.current
        if (!owns() || reading.current || writing.current || timer.current !== undefined || view.loading || view.error !== undefined || !view.nextCursor) return
        void load(view.nextCursor)
    }, [load, owns])

    const modify = useCallback(async (operation: () => Promise<unknown>): Promise<boolean> => {
        if (!owns() || writing.current || stateRef.current.error !== undefined) return false
        const owner = lifecycle.current
        writing.current = true
        const { operationError: _error, ...previous } = stateRef.current
        publish({ ...previous, writing: true })
        invalidate()
        let succeeded = false
        try {
            await operation()
            succeeded = true
        } catch (error) {
            if (owns() && owner === lifecycle.current) publish({ ...stateRef.current, operationError: error ?? new Error('Could not update history.') })
        } finally {
            if (owns() && owner === lifecycle.current) {
                writing.current = false
                publish({ ...stateRef.current, writing: false })
                await reload()
            }
        }
        return succeeded && owns() && owner === lifecycle.current
    }, [invalidate, owns, publish, reload])
    const setFavorite = useCallback((id: string, favorite: boolean) => modify(() => client.setFavorite(id, favorite)), [client, modify])
    const remove = useCallback((id: string) => modify(() => client.remove(id)), [client, modify])
    const clear = useCallback(() => modify(() => client.clear()), [client, modify])

    return { state, getItems: () => stateRef.current.items, search, setFilter, loadMore, reload, setFavorite, remove, clear }
}
