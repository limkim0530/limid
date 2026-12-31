import { MAX_VOCABULARY_QUERY_LENGTH, type VocabularyCursor, type VocabularyItemV1 } from '@limid/contracts'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { VocabularyClient } from '../../platform/chrome/runtime/vocabulary-client'
import { readPages } from '../workbench/read-pages'

export interface VocabularyViewState {
    items: VocabularyItemV1[]
    nextCursor?: VocabularyCursor
    truncated: boolean
    loading: boolean
    writing: boolean
    /** Raw failures are localized separately for reads and modifications by the panel. */
    error?: unknown
    operationError?: { kind: 'forget' | 'clear'; reason: unknown }
    query: string
    count?: number
}

export const VOCABULARY_PAGE_SIZE = 30
const SEARCH_DEBOUNCE_MS = 200

/** Synchronous intent/owner guards; every write ends with a fresh read of the pages on screen and the full-store count. */
export function useVocabulary(client: VocabularyClient, options: { pageSize?: number } = {}) {
    const pageSize = options.pageSize ?? VOCABULARY_PAGE_SIZE
    const [state, setState] = useState<VocabularyViewState>({ items: [], truncated: false, loading: true, writing: false, query: '' })
    const stateRef = useRef(state)
    const generation = useRef(0)
    const lifecycle = useRef(0)
    const active = useRef(false)
    const clientRef = useRef(client)
    const pageSizeRef = useRef(pageSize)
    clientRef.current = client
    pageSizeRef.current = pageSize
    const queryRef = useRef('')
    const reading = useRef(false)
    const writing = useRef(false)
    const hasSnapshot = useRef(false)
    /** Pages on screen. A refresh reads as many again, so that rows added with "Load more" stay. */
    const pages = useRef(1)
    const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
    const owns = useCallback(() => active.current && clientRef.current === client && pageSizeRef.current === pageSize, [client, pageSize])
    const publish = useCallback((next: VocabularyViewState) => {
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
        publish({ ...previous, items: clearItems ? [] : previous.items, truncated: false, loading: true, writing: writing.current, query: queryRef.current })
    }, [cancelTimer, publish])

    const load = useCallback(async (cursor?: VocabularyCursor, silent = false): Promise<void> => {
        if (!owns() || writing.current) return
        const token = ++generation.current
        const owner = lifecycle.current
        const query = queryRef.current
        reading.current = true
        if (!silent) publish({ ...stateRef.current, loading: true })
        const current = () => owns() && owner === lifecycle.current && token === generation.current && query === queryRef.current
        const cursorCurrent = () => !cursor || (stateRef.current.nextCursor?.id === cursor.id && stateRef.current.nextCursor.updatedAt === cursor.updatedAt)
        try {
            // One UI generation; these remain two independent database messages, not an atomic snapshot.
            const [page, count] = await Promise.all([
                readPages((from: VocabularyCursor | undefined) => client.list({ limit: pageSize, ...(from ? { cursor: from } : {}), ...(query ? { query } : {}) }), cursor, cursor ? 1 : pages.current, current),
                client.count(),
            ])
            if (!current() || !cursorCurrent()) return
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
                items, ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}), truncated: page.truncated,
                loading: false, writing: false, query, count,
                ...(previous.operationError === undefined ? {} : { operationError: previous.operationError }),
            })
        } catch (reason) {
            if (!current() || !cursorCurrent()) return
            hasSnapshot.current = false
            const { nextCursor: _cursor, count: _count, ...previous } = stateRef.current
            publish({ ...previous, truncated: false, loading: false, error: reason ?? new Error('Could not load the vocabulary.') })
        } finally {
            if (current()) reading.current = false
        }
    }, [client, pageSize, owns, publish])
    const reload = useCallback(async (): Promise<void> => {
        if (!owns()) return
        invalidate()
        await load()
    }, [invalidate, load, owns])
    const recover = useCallback(() => {
        if (!owns() || reading.current || writing.current || timer.current !== undefined) return
        // Keep successful empty and nonempty views readable while activation refreshes them.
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
        publish({ items: [], truncated: false, loading: true, writing: false, query: queryRef.current })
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
        queryRef.current = raw.slice(0, MAX_VOCABULARY_QUERY_LENGTH)
        invalidate(true)
        if (writing.current) return
        timer.current = setTimeout(() => {
            timer.current = undefined
            void load()
        }, SEARCH_DEBOUNCE_MS)
    }, [invalidate, load, owns])

    const loadMore = useCallback(() => {
        const view = stateRef.current
        if (!owns() || reading.current || writing.current || timer.current !== undefined || view.loading || view.error !== undefined || !view.nextCursor) return
        void load(view.nextCursor)
    }, [load, owns])

    const modify = useCallback(async (kind: 'forget' | 'clear', operation: () => Promise<void>): Promise<boolean> => {
        if (!owns() || writing.current || stateRef.current.error !== undefined) return false
        const owner = lifecycle.current
        writing.current = true
        const { operationError: _error, ...previous } = stateRef.current
        publish({ ...previous, writing: true })
        invalidate()
        let succeeded = false
        const current = () => owns() && owner === lifecycle.current
        try {
            await operation()
            succeeded = true
        } catch (reason) {
            if (current()) publish({ ...stateRef.current, operationError: { kind, reason: reason ?? new Error('Could not update the vocabulary.') } })
        } finally {
            if (current()) {
                writing.current = false
                publish({ ...stateRef.current, writing: false })
                await reload()
            }
        }
        return succeeded && current()
    }, [invalidate, owns, publish, reload])
    const forget = useCallback((id: string) => modify('forget', () => client.forget(id)), [client, modify])
    const clear = useCallback(() => modify('clear', () => client.clear()), [client, modify])

    return { state, getItems: () => stateRef.current.items, search, loadMore, reload, forget, clear }
}
