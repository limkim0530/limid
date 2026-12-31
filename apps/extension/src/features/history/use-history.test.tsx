import type { HistoryItemV1, HistoryListQuery, HistoryPage, HistoryStats } from '@limid/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HistoryClient } from '../../platform/chrome/runtime/history-client'
import { useHistory } from './use-history'

interface Deferred<T> { promise: Promise<T>; resolve: (value: T) => void; reject: (reason: unknown) => void }
function deferred<T>(): Deferred<T> {
    let resolve!: (value: T) => void
    let reject!: (reason: unknown) => void
    const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
    return { promise, resolve, reject }
}
const item = (id: string, favorite = false): HistoryItemV1 => ({ outputRenderingFormat: 'inherit' as const, schemaVersion: 1, id, dedupeKey: 'a'.repeat(64), createdAt: 1, updatedAt: 2, text: id, result: `result ${id}`, actionId: 'translate', actionName: 'Translate', providerId: 'p', providerName: 'Provider', modelId: 'm', sourceLanguage: 'auto', targetLanguage: 'zh-Hans', surface: 'workbench', favorite })

function controlledClient() {
    const pages: { query: HistoryListQuery; pending: Deferred<HistoryPage> }[] = []
    const stats: Deferred<HistoryStats>[] = []
    const stars: { id: string; favorite: boolean; pending: Deferred<HistoryItemV1 | undefined> }[] = []
    const removes: { id: string; pending: Deferred<undefined> }[] = []
    const clears: Deferred<undefined>[] = []
    const listeners = new Set<() => void>()
    const client: HistoryClient = {
        list: vi.fn((query: HistoryListQuery) => { const pending = deferred<HistoryPage>(); pages.push({ query, pending }); return pending.promise }),
        stats: vi.fn(() => { const pending = deferred<HistoryStats>(); stats.push(pending); return pending.promise }),
        count: vi.fn(async () => (await client.stats()).count),
        setFavorite: vi.fn((id: string, favorite: boolean) => { const pending = deferred<HistoryItemV1 | undefined>(); stars.push({ id, favorite, pending }); return pending.promise }),
        remove: vi.fn((id: string) => { const pending = deferred<undefined>(); removes.push({ id, pending }); return pending.promise }),
        clear: vi.fn(() => { const pending = deferred<undefined>(); clears.push(pending); return pending.promise }),
        subscribe: vi.fn((listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }),
    }
    return { client, pages, stats, stars, removes, clears, listeners }
}

let root: Root
let element: HTMLDivElement
let mounted: boolean
let current: ReturnType<typeof useHistory>
let control: ReturnType<typeof controlledClient>
function Harness({ client, pageSize = 30 }: { client: HistoryClient; pageSize?: number }) { current = useHistory(client, { pageSize }); return <span>{current.state.query}</span> }
async function settle(index: number, items: HistoryItemV1[], extra: Partial<HistoryPage> = {}, counts: HistoryStats = { count: items.length, favoriteCount: items.filter((row) => row.favorite).length }, source = control) {
    await act(async () => {
        source.pages[index]!.pending.resolve({ items, truncated: false, ...extra })
        source.stats[index]!.resolve(counts)
    })
}

beforeEach(async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    vi.useFakeTimers()
    control = controlledClient()
    element = document.createElement('div')
    document.body.append(element)
    root = createRoot(element)
    mounted = true
    await act(async () => { root.render(<Harness client={control.client} />) })
})
afterEach(async () => {
    if (mounted) await act(async () => { root.unmount() })
    element.remove()
    vi.restoreAllMocks()
    vi.useRealTimers()
})

describe('history intent generations', () => {
    it.each(['success', 'failure', 'count failure'])('ignores old first-page %s during the 200ms debounce window', async (outcome) => {
        await act(async () => { current.search('latest') })
        expect(current.state).toMatchObject({ query: 'latest', items: [], loading: true })
        await act(async () => {
            if (outcome === 'failure') control.pages[0]!.pending.reject(new Error('old read'))
            else control.pages[0]!.pending.resolve({ items: [item('old')], truncated: false })
            if (outcome === 'count failure') control.stats[0]!.reject(new Error('old count'))
            else control.stats[0]!.resolve({ count: 999, favoriteCount: 999 })
        })
        expect(current.state.items).toEqual([])
        expect(current.state.error).toBeUndefined()
        expect(current.state.count).toBeUndefined()
        expect(current.state.loading).toBe(true)
        await act(async () => { vi.advanceTimersByTime(200) })
        expect(control.pages[1]!.query).toEqual({ limit: 30, filter: 'all', query: 'latest' })
        await settle(1, [item('latest', true)])
        expect(current.state).toMatchObject({ query: 'latest', items: [item('latest', true)], count: 1, favoriteCount: 1, loading: false })
    })
    it('cancels old debounce timers on filters and reload while preserving the latest query', async () => {
        await settle(0, [item('initial')])
        await act(async () => { current.search('first'); current.setFilter('favorites') })
        expect(control.pages[1]!.query).toEqual({ limit: 30, filter: 'favorites', query: 'first' })
        await act(async () => { current.search('last'); void current.reload() })
        expect(control.pages[2]!.query).toEqual({ limit: 30, filter: 'favorites', query: 'last' })
        await settle(2, [item('last', true)])
        await settle(1, [item('old filter', true)])
        await act(async () => { vi.advanceTimersByTime(500) })
        expect(control.pages).toHaveLength(3)
        expect(current.state.items.map((row) => row.id)).toEqual(['last'])
    })
    it('synchronously rejects duplicate paging and deduplicates within a returned page', async () => {
        await settle(0, [item('a')], { nextCursor: { updatedAt: 2, id: 'a' } })
        await act(async () => { current.loadMore(); current.loadMore() })
        expect(control.pages).toHaveLength(2)
        await settle(1, [item('a'), item('b'), item('b')], {}, { count: 2, favoriteCount: 0 })
        expect(current.state.items.map((row) => row.id)).toEqual(['a', 'b'])
        expect(current.state.nextCursor).toBeUndefined()
    })
    it('discards an old appended page after search changes', async () => {
        await settle(0, [item('a')], { nextCursor: { updatedAt: 2, id: 'a' } })
        await act(async () => { current.loadMore(); current.search('new'); current.loadMore() })
        expect(control.pages).toHaveLength(2)
        await settle(1, [item('old appended')])
        expect(current.state.items).toEqual([])
        expect(current.state.loading).toBe(true)
        await act(async () => { vi.advanceTimersByTime(200) })
        await settle(2, [item('new')])
        expect(current.state.items.map((row) => row.id)).toEqual(['new'])
    })
})

describe('history writes and refreshes', () => {
    it('invalidates old paging before a write, rejects a second write, and defers changed intent and revisions until commit', async () => {
        await settle(0, [item('a'), item('b')], { nextCursor: { updatedAt: 2, id: 'b' } })
        let operation!: Promise<boolean>
        await act(async () => { current.loadMore(); operation = current.remove('a'); void current.clear() })
        expect(control.removes).toHaveLength(1)
        expect(control.clears).toHaveLength(0)
        expect(current.state.items.map((row) => row.id)).toEqual(['a', 'b'])
        expect(current.state.writing).toBe(true)
        expect(current.state.nextCursor).toBeUndefined()
        await act(async () => {
            current.setFilter('favorites')
            current.search('current')
            for (const listener of control.listeners) listener()
            vi.advanceTimersByTime(500)
        })
        expect(control.pages).toHaveLength(2)
        await settle(1, [item('old appended')], {}, { count: 999, favoriteCount: 999 })
        expect(current.state.items).toEqual([])
        expect(current.state.loading).toBe(true)
        await act(async () => { control.removes[0]!.pending.resolve(undefined) })
        expect(control.pages[2]!.query).toEqual({ limit: 30, filter: 'favorites', query: 'current' })
        await settle(2, [item('current', true)])
        expect(await operation).toBe(true)
        expect(current.state).toMatchObject({ writing: false, loading: false, count: 1, favoriteCount: 1 })
    })
    it('never marks a failed star optimistically and distinguishes refresh failure after committed success', async () => {
        await settle(0, [item('a')])
        let failure!: Promise<boolean>
        await act(async () => { failure = current.setFavorite('a', true) })
        expect(current.state.items[0]?.favorite).toBe(false)
        const writeError = new Error('write failed')
        await act(async () => { control.stars[0]!.pending.reject(writeError) })
        await settle(1, [item('a')])
        expect(await failure).toBe(false)
        expect(current.state.operationError).toBe(writeError)
        expect(current.state.items[0]?.favorite).toBe(false)
        let success!: Promise<boolean>
        await act(async () => { success = current.setFavorite('a', true) })
        expect(current.state.operationError).toBeUndefined()
        await act(async () => { control.stars[1]!.pending.resolve(item('a', true)) })
        const readError = new Error('refresh failed')
        await act(async () => {
            control.pages[2]!.pending.reject(readError)
            control.stats[2]!.resolve({ count: 1, favoriteCount: 1 })
        })
        expect(await success).toBe(true)
        expect(current.state.operationError).toBeUndefined()
        expect(current.state.error).toBe(readError)
        const blocked = await current.remove('a')
        expect(blocked).toBe(false)
        expect(control.removes).toHaveLength(0)
        await act(async () => { void current.reload() })
        await settle(3, [item('a', true)])
        expect(current.state.error).toBeUndefined()
    })
    it('uses current truth after clear instead of forcing count zero over a concurrent new record', async () => {
        await settle(0, [item('a', true)])
        let operation!: Promise<boolean>
        await act(async () => { operation = current.clear() })
        await act(async () => { control.clears[0]!.resolve(undefined) })
        await settle(1, [item('written after clear')])
        expect(await operation).toBe(true)
        expect(current.state.count).toBe(1)
        expect(current.state.items[0]?.id).toBe('written after clear')
    })
    it('does not revive an already deleted id from a late star response', async () => {
        await settle(0, [item('a', true)])
        let operation!: Promise<boolean>
        await act(async () => { operation = current.setFavorite('a', false) })
        await act(async () => { control.stars[0]!.pending.resolve(undefined) })
        await settle(1, [])
        expect(await operation).toBe(true)
        expect(current.state.items).toEqual([])
        expect(current.state.count).toBe(0)
    })
    it.each(['star', 'delete', 'notification', 'focus'])('keeps the rows added with Load more after a %s, with one publication of the refreshed pages', async (cause) => {
        await settle(0, [item('a')], { nextCursor: { updatedAt: 2, id: 'a' } })
        await act(async () => { current.loadMore() })
        await settle(1, [item('b')], { nextCursor: { updatedAt: 2, id: 'b' } }, { count: 3, favoriteCount: 0 })
        let operation: Promise<boolean> | undefined
        await act(async () => {
            if (cause === 'star') { operation = current.setFavorite('b', true); control.stars[0]!.pending.resolve(item('b', true)) }
            else if (cause === 'delete') { operation = current.remove('a'); control.removes[0]!.pending.resolve(undefined) }
            else if (cause === 'notification') for (const listener of control.listeners) listener()
            else window.dispatchEvent(new Event('focus'))
        })
        const first = cause === 'delete' ? 'b' : 'a'
        const second = cause === 'delete' ? item('c') : item('b', cause === 'star')
        expect(control.pages[2]!.query).toEqual({ limit: 30, filter: 'all' })
        await act(async () => { control.stats[2]!.resolve({ count: 3, favoriteCount: 0 }); control.pages[2]!.pending.resolve({ items: [item(first)], truncated: false, nextCursor: { updatedAt: 2, id: first } }) })
        expect(current.state.items.map((row) => row.id)).toEqual(['a', 'b'])
        expect(control.pages[3]!.query).toEqual({ limit: 30, filter: 'all', cursor: { updatedAt: 2, id: first } })
        await act(async () => { control.pages[3]!.pending.resolve({ items: [second], truncated: false, nextCursor: { updatedAt: 2, id: second.id } }) })
        if (operation) expect(await operation).toBe(true)
        expect(control.pages).toHaveLength(4)
        expect(current.state).toMatchObject({ items: [item(first), second], nextCursor: { updatedAt: 2, id: second.id }, loading: false, writing: false, count: 3 })
    })
    it('starts again with one page after a new search or filter, and when fewer pages are left', async () => {
        await settle(0, [item('a')], { nextCursor: { updatedAt: 2, id: 'a' } })
        await act(async () => { current.loadMore() })
        await settle(1, [item('b')])
        await act(async () => { current.setFilter('favorites') })
        await settle(2, [item('c', true)], { nextCursor: { updatedAt: 2, id: 'c' } })
        expect(control.pages).toHaveLength(3)
        await act(async () => { current.loadMore() })
        await settle(3, [item('d', true)])
        await act(async () => { void current.reload() })
        await settle(4, [item('c', true)])
        await act(async () => { void current.reload() })
        await settle(5, [item('c', true)], { nextCursor: { updatedAt: 2, id: 'c' } })
        expect(control.pages).toHaveLength(6)
        expect(current.state.items.map((row) => row.id)).toEqual(['c'])
    })
    it('stops reading further pages once a new search replaces the refresh', async () => {
        await settle(0, [item('a')], { nextCursor: { updatedAt: 2, id: 'a' } })
        await act(async () => { current.loadMore() })
        await settle(1, [item('b')])
        await act(async () => { void current.reload(); current.search('new') })
        await settle(2, [item('a')], { nextCursor: { updatedAt: 2, id: 'a' } })
        expect(control.pages).toHaveLength(3)
        expect(current.state).toMatchObject({ items: [], query: 'new', loading: true })
    })
    it('keeps every row when a later page of a refresh fails, and retries all of them', async () => {
        await settle(0, [item('a')], { nextCursor: { updatedAt: 2, id: 'a' } })
        await act(async () => { current.loadMore() })
        await settle(1, [item('b')])
        await act(async () => { void current.reload() })
        await settle(2, [item('a')], { nextCursor: { updatedAt: 2, id: 'a' } })
        const error = new Error('second page failed')
        await act(async () => { control.pages[3]!.pending.reject(error) })
        expect(current.state).toMatchObject({ items: [item('a'), item('b')], error, loading: false })
        await act(async () => { void current.reload() })
        await settle(3, [], {}, { count: 2, favoriteCount: 0 })
        await act(async () => { control.pages[4]!.pending.resolve({ items: [item('a')], truncated: false, nextCursor: { updatedAt: 2, id: 'a' } }) })
        await act(async () => { control.pages[5]!.pending.resolve({ items: [item('b')], truncated: false }) })
        expect(current.state).toMatchObject({ items: [item('a'), item('b')], loading: false, count: 2 })
        expect(current.state.error).toBeUndefined()
    })
})

describe('history lifetime and visibility', () => {
    it('ignores old client reads, writes and finally callbacks after client replacement', async () => {
        await settle(0, [item('old')])
        let operation!: Promise<boolean>
        await act(async () => { operation = current.setFavorite('old', true) })
        const replacement = controlledClient()
        await act(async () => { root.render(<Harness client={replacement.client} />) })
        expect(control.listeners.size).toBe(0)
        await settle(0, [item('replacement')], {}, { count: 1, favoriteCount: 0 }, replacement)
        await act(async () => { control.stars[0]!.pending.reject(new Error('old client write')) })
        expect(await operation).toBe(false)
        expect(current.state).toMatchObject({ items: [item('replacement')], writing: false, loading: false })
        expect(current.state.operationError).toBeUndefined()
        expect(control.pages).toHaveLength(1)
    })
    it('clears subscriptions and debounce timers on unmount and ignores late reads', async () => {
        await act(async () => { current.search('unmounted') })
        await act(async () => { root.unmount() })
        mounted = false
        expect(control.listeners.size).toBe(0)
        await act(async () => {
            control.pages[0]!.pending.resolve({ items: [item('late')], truncated: false })
            control.stats[0]!.resolve({ count: 100, favoriteCount: 100 })
            vi.advanceTimersByTime(500)
            window.dispatchEvent(new Event('focus'))
        })
        expect(control.pages).toHaveLength(1)
    })
    it('shares initialization and focus/visible reads, and ignores hidden transitions', async () => {
        await act(async () => { window.dispatchEvent(new Event('focus')) })
        expect(control.pages).toHaveLength(1)
        expect(current.state.loading).toBe(true)
        await settle(0, [item('fresh', true)])
        const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
        await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
        expect(control.pages).toHaveLength(1)
        visibility.mockReturnValue('visible')
        await act(async () => { window.dispatchEvent(new Event('focus')); document.dispatchEvent(new Event('visibilitychange')) })
        expect(control.pages).toHaveLength(2)
        expect(current.state.loading).toBe(false)
        await settle(1, [item('visible')])
        expect(current.state.items.map((row) => row.id)).toEqual(['visible'])
    })
})

describe('history automatic activation recovery', () => {
    it.each(['empty', 'nonempty'])('retains a successful %s snapshot and read-locks paging until fresh truth arrives', async (kind) => {
        const rows = kind === 'empty' ? [] : [item('a', true)]
        const cursor = kind === 'empty' ? {} : { nextCursor: { updatedAt: 2, id: 'a' }, truncated: true }
        await settle(0, rows, cursor)
        const snapshot = current.state
        vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
        await act(async () => {
            window.dispatchEvent(new Event('focus'))
            document.dispatchEvent(new Event('visibilitychange'))
            current.loadMore()
        })
        expect(control.pages).toHaveLength(2)
        expect(control.pages[1]!.query).toEqual({ limit: 30, filter: 'all' })
        expect(current.state).toBe(snapshot)
        await settle(1, [item('fresh', true), item('fresh', true)], { nextCursor: { updatedAt: 1, id: 'fresh' } }, { count: 3, favoriteCount: 2 })
        expect(current.state).toMatchObject({ items: [item('fresh', true)], count: 3, favoriteCount: 2, loading: false, truncated: false, nextCursor: { updatedAt: 1, id: 'fresh' } })
    })
    it('does not advance or cancel search debounce, or supersede its foreground read', async () => {
        await settle(0, [item('a')])
        vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
        await act(async () => { current.search('latest'); vi.advanceTimersByTime(199); window.dispatchEvent(new Event('focus')); document.dispatchEvent(new Event('visibilitychange')) })
        expect(control.pages).toHaveLength(1)
        expect(current.state).toMatchObject({ query: 'latest', items: [], loading: true })
        await act(async () => { vi.advanceTimersByTime(1); window.dispatchEvent(new Event('focus')) })
        expect(control.pages).toHaveLength(2)
        expect(control.pages[1]!.query).toEqual({ limit: 30, filter: 'all', query: 'latest' })
        await settle(1, [item('latest')])
    })
    it('does not invalidate an appended page already being read', async () => {
        await settle(0, [item('a')], { nextCursor: { updatedAt: 2, id: 'a' } })
        await act(async () => { current.loadMore(); window.dispatchEvent(new Event('focus')) })
        expect(control.pages).toHaveLength(2)
        await settle(1, [item('b')], {}, { count: 2, favoriteCount: 0 })
        expect(current.state.items).toEqual([item('a'), item('b')])
    })
    it.each(['list', 'stats'])('reports a real silent %s failure, keeps rows, and retries in the foreground', async (failure) => {
        await settle(0, [item('a')], { nextCursor: { updatedAt: 2, id: 'a' } })
        await act(async () => { window.dispatchEvent(new Event('focus')) })
        const error = new Error('activation read failed')
        await act(async () => {
            if (failure === 'list') control.pages[1]!.pending.reject(error)
            else control.pages[1]!.pending.resolve({ items: [item('uncommitted')], truncated: false })
            if (failure === 'stats') control.stats[1]!.reject(error)
            else control.stats[1]!.resolve({ count: 999, favoriteCount: 999 })
        })
        expect(current.state).toMatchObject({ items: [item('a')], error, loading: false })
        expect(current.state.count).toBeUndefined()
        expect(current.state.favoriteCount).toBeUndefined()
        expect(await current.remove('a')).toBe(false)
        await act(async () => { current.loadMore(); void current.reload(); window.dispatchEvent(new Event('focus')) })
        expect(control.pages).toHaveLength(3)
        expect(current.state.loading).toBe(true)
        expect(current.state.error).toBeUndefined()
        await settle(2, [item('restored', true)])
        expect(current.state).toMatchObject({ items: [item('restored', true)], count: 1, favoriteCount: 1, loading: false })
    })
    it('uses foreground recovery when initialization has failed without a successful snapshot', async () => {
        await act(async () => { control.pages[0]!.pending.reject(new Error('initial')); control.stats[0]!.resolve({ count: 0, favoriteCount: 0 }) })
        await act(async () => { window.dispatchEvent(new Event('focus')) })
        expect(current.state).toMatchObject({ items: [], loading: true })
        expect(current.state.error).toBeUndefined()
        await settle(1, [])
        await act(async () => { window.dispatchEvent(new Event('focus')) })
        expect(current.state).toMatchObject({ items: [], loading: false, count: 0 })
        await settle(2, [])
    })
    it.each(['success', 'failure', 'stats failure'])('rejects a late silent %s after a new query invalidates it synchronously', async (outcome) => {
        await settle(0, [item('a')])
        await act(async () => { window.dispatchEvent(new Event('focus')); current.search('latest') })
        await act(async () => {
            if (outcome === 'failure') control.pages[1]!.pending.reject(new Error('late list'))
            else control.pages[1]!.pending.resolve({ items: [item('late')], truncated: false })
            if (outcome === 'stats failure') control.stats[1]!.reject(new Error('late stats'))
            else control.stats[1]!.resolve({ count: 999, favoriteCount: 999 })
        })
        expect(current.state).toMatchObject({ items: [], query: 'latest', loading: true, count: 1 })
        expect(current.state.error).toBeUndefined()
        await act(async () => { vi.advanceTimersByTime(200) })
        await settle(2, [item('latest')])
    })
    it.each(['reload', 'notification', 'filter'])('gives explicit %s priority over silent recovery and its late errors', async (intent) => {
        await settle(0, [item('a')])
        await act(async () => {
            window.dispatchEvent(new Event('focus'))
            if (intent === 'reload') void current.reload()
            else if (intent === 'filter') current.setFilter('favorites')
            else for (const listener of control.listeners) listener()
        })
        expect(current.state.loading).toBe(true)
        expect(control.pages).toHaveLength(3)
        await settle(2, [item('fresh', true)])
        await act(async () => { control.pages[1]!.pending.reject(new Error('late automatic')); control.stats[1]!.resolve({ count: 999, favoriteCount: 999 }) })
        expect(current.state).toMatchObject({ items: [item('fresh', true)], loading: false, count: 1, favoriteCount: 1, filter: intent === 'filter' ? 'favorites' : 'all' })
        expect(current.state.error).toBeUndefined()
    })
    it('defers activation through a write and preserves its failure across subsequent silent reads', async () => {
        await settle(0, [item('a')])
        vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
        let operation!: Promise<boolean>
        await act(async () => { window.dispatchEvent(new Event('focus')); operation = current.remove('a'); window.dispatchEvent(new Event('focus')); document.dispatchEvent(new Event('visibilitychange')) })
        expect(control.pages).toHaveLength(2)
        await settle(1, [item('late')], {}, { count: 999, favoriteCount: 999 })
        expect(current.state.items).toEqual([item('a')])
        const error = new Error('write failed')
        await act(async () => { control.removes[0]!.pending.reject(error) })
        await act(async () => { window.dispatchEvent(new Event('focus')) })
        expect(control.pages).toHaveLength(3)
        await settle(2, [item('a')])
        expect(await operation).toBe(false)
        await act(async () => { window.dispatchEvent(new Event('focus')) })
        expect(current.state).toMatchObject({ loading: false, operationError: error })
        await settle(3, [item('a')])
        expect(current.state.operationError).toBe(error)
    })
    it.each(['client', 'pageSize'])('starts a fresh foreground lifecycle on %s replacement and rejects old silent callbacks', async (replacement) => {
        await settle(0, [item('a')])
        const old = current
        await act(async () => { window.dispatchEvent(new Event('focus')) })
        const next = replacement === 'client' ? controlledClient() : control
        await act(async () => { root.render(<Harness client={next.client} pageSize={replacement === 'pageSize' ? 10 : 30} />) })
        expect(current.state).toMatchObject({ loading: true, items: [] })
        const index = replacement === 'client' ? 0 : 2
        expect(next.pages[index]!.query.limit).toBe(replacement === 'pageSize' ? 10 : 30)
        await settle(index, [item('new')], {}, { count: 1, favoriteCount: 0 }, next)
        await act(async () => { control.pages[1]!.pending.resolve({ items: [item('old')], truncated: false }); control.stats[1]!.reject(new Error('old lifecycle')); void old.reload() })
        expect(current.state).toMatchObject({ loading: false, items: [item('new')], count: 1 })
        expect(current.state.error).toBeUndefined()
        expect(next.pages).toHaveLength(index + 1)
    })
    it('does not publish silent results or restart reads after unmount', async () => {
        await settle(0, [item('a')])
        await act(async () => { window.dispatchEvent(new Event('focus')) })
        const snapshot = current.state
        await act(async () => { root.unmount() })
        mounted = false
        await settle(1, [item('late')], {}, { count: 999, favoriteCount: 999 })
        await act(async () => { window.dispatchEvent(new Event('focus')) })
        expect(current.state).toBe(snapshot)
        expect(control.listeners.size).toBe(0)
        expect(control.pages).toHaveLength(2)
    })
})
