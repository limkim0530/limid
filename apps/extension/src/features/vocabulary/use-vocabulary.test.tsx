import type { VocabularyItemV1, VocabularyPage } from '@limid/contracts'
import { act, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { VocabularyClient } from '../../platform/chrome/runtime/vocabulary-client'
import { controlledVocabularyClient, vocabularyItem as item } from '../../test-utils/vocabulary'
import { useVocabulary } from './use-vocabulary'

let root: Root
let element: HTMLDivElement
let mounted: boolean
let current: ReturnType<typeof useVocabulary>
let control: ReturnType<typeof controlledVocabularyClient>
function Harness({ client, pageSize = 30 }: { client: VocabularyClient; pageSize?: number }) { current = useVocabulary(client, { pageSize }); return <span>{current.state.query}</span> }
async function render(client = control.client, pageSize = 30) { await act(async () => { root.render(<Harness client={client} pageSize={pageSize} />) }) }
async function settle(index: number, items: VocabularyItemV1[], extra: Partial<VocabularyPage> = {}, count = items.length, source = control) {
    await act(async () => {
        source.pages[index]!.pending.resolve({ items, truncated: false, ...extra })
        source.counts[index]!.resolve(count)
    })
}
beforeEach(async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    vi.useFakeTimers()
    control = controlledVocabularyClient()
    element = document.createElement('div')
    document.body.append(element)
    root = createRoot(element)
    mounted = true
    await render()
})
afterEach(async () => {
    if (mounted) await act(async () => { root.unmount() })
    element.remove()
    vi.restoreAllMocks()
    vi.useRealTimers()
})

describe('vocabulary read intent and cursor ownership', () => {
    it('starts loading with an unknown count, not a confirmed empty store', () => {
        expect(current.state).toEqual({ items: [], truncated: false, loading: true, writing: false, query: '' })
        expect(control.pages[0]!.query).toEqual({ limit: 30 })
    })
    it.each(['success', 'list failure', 'count failure'])('invalidates old %s immediately within search debounce', async (outcome) => {
        await act(async () => { current.search('latest'); current.loadMore() })
        await act(async () => {
            if (outcome === 'list failure') control.pages[0]!.pending.reject(new Error('old query'))
            else control.pages[0]!.pending.resolve({ items: [item('old')], truncated: false })
            if (outcome === 'count failure') control.counts[0]!.reject(new Error('old count'))
            else control.counts[0]!.resolve(999)
        })
        expect(current.state).toMatchObject({ query: 'latest', items: [], loading: true })
        expect(current.state.error).toBeUndefined()
        expect(current.state.count).toBeUndefined()
        expect(control.pages).toHaveLength(1)
        await act(async () => { vi.advanceTimersByTime(200) })
        expect(control.pages[1]!.query).toEqual({ limit: 30, query: 'latest' })
        await settle(1, [item('latest')], {}, 3)
        expect(current.state).toMatchObject({ query: 'latest', items: [item('latest')], count: 3, loading: false })
    })
    it('caps input at 200 UTF-16 units and cancels debounce on reload or notification', async () => {
        await settle(0, [item('initial')])
        await act(async () => { current.search('x'.repeat(201)); void current.reload() })
        expect(current.state.query).toHaveLength(200)
        expect(control.pages[1]!.query).toEqual({ limit: 30, query: 'x'.repeat(200) })
        await act(async () => { current.search('latest'); for (const listener of control.listeners) listener() })
        await settle(2, [item('latest')])
        await settle(1, [item('stale')])
        await act(async () => { vi.advanceTimersByTime(500) })
        expect(control.pages).toHaveLength(3)
        expect(current.state.items).toEqual([item('latest')])
    })
    it('refuses same-event duplicate paging and deduplicates within and across pages', async () => {
        await settle(0, [item('a'), item('a')], { nextCursor: { updatedAt: 2, id: 'a' } }, 2)
        expect(current.state.items).toEqual([item('a')])
        await act(async () => { current.loadMore(); current.loadMore() })
        expect(control.pages).toHaveLength(2)
        expect(control.pages[1]!.query.cursor).toEqual({ updatedAt: 2, id: 'a' })
        await settle(1, [item('a'), item('b'), item('b')], { truncated: true, nextCursor: { updatedAt: 1, id: 'b' } }, 2)
        expect(current.state.items).toEqual([item('a'), item('b')])
        expect(current.state.truncated).toBe(true)
        expect(current.state.nextCursor).toEqual({ updatedAt: 1, id: 'b' })
    })
    it('clears old cursors during debounce and discards an old appended page after search', async () => {
        await settle(0, [item('a')], { nextCursor: { updatedAt: 2, id: 'a' } })
        await act(async () => { current.loadMore(); current.search('new'); current.loadMore() })
        expect(control.pages).toHaveLength(2)
        expect(current.state.nextCursor).toBeUndefined()
        await settle(1, [item('old appended')], {}, 999)
        expect(current.state.items).toEqual([])
        expect(current.state.count).toBe(1)
        await act(async () => { vi.advanceTimersByTime(200) })
        expect(control.pages[2]!.query).toEqual({ limit: 30, query: 'new' })
        await settle(2, [item('new')])
    })
    it('preserves confirmed rows on read failure, clears count/cursor, blocks pagination and retries the first page', async () => {
        await settle(0, [item('a')], { nextCursor: { updatedAt: 2, id: 'a' } })
        await act(async () => { current.loadMore() })
        const reason = new Error('current read')
        await act(async () => { control.pages[1]!.pending.reject(reason); control.counts[1]!.resolve(2) })
        expect(current.state.items).toEqual([item('a')])
        expect(current.state.count).toBeUndefined()
        expect(current.state.nextCursor).toBeUndefined()
        expect(current.state.error).toBe(reason)
        await act(async () => { current.loadMore(); void current.reload() })
        expect(control.pages).toHaveLength(3)
        expect(control.pages[2]!.query).toEqual({ limit: 30 })
        await settle(2, [item('fresh')], {}, 9)
        expect(current.state.error).toBeUndefined()
        expect(current.state.count).toBe(9)
        expect(current.state.items).toEqual([item('fresh')])
    })
})

describe('vocabulary committed writes and fresh truth', () => {
    it.each(['forget', 'clear'] as const)('invalidates a pre-%s read without optimistic changes and ignores it after fresh results', async (operation) => {
        await settle(0, [item('a'), item('b')], { nextCursor: { updatedAt: 2, id: 'b' } }, 2)
        let pending!: Promise<boolean>
        await act(async () => { void current.reload(); pending = operation === 'forget' ? current.forget('a') : current.clear() })
        expect(current.state.items).toEqual([item('a'), item('b')])
        expect(current.state.count).toBe(2)
        expect(current.state.writing).toBe(true)
        expect(current.state.nextCursor).toBeUndefined()
        await act(async () => { if (operation === 'forget') control.forgets[0]!.pending.resolve(undefined); else control.clears[0]!.resolve(undefined) })
        expect(control.pages[2]!.query).toEqual({ limit: 30 })
        await settle(2, operation === 'forget' ? [item('b')] : [item('new from other window')], {}, 1)
        await expect(pending).resolves.toBe(true)
        await settle(1, [item('a'), item('b')], {}, 2)
        expect(current.state.items).toEqual(operation === 'forget' ? [item('b')] : [item('new from other window')])
        expect(current.state.count).toBe(1)
    })
    it('rejects second writes synchronously and defers search, notification, focus and visible reads until the latest first page', async () => {
        await settle(0, [item('a')], { nextCursor: { updatedAt: 2, id: 'a' } })
        vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
        let pending!: Promise<boolean>
        let rejected!: Promise<boolean>
        await act(async () => {
            current.loadMore()
            pending = current.forget('a')
            rejected = current.clear()
            current.search('latest')
            for (const listener of control.listeners) listener()
            window.dispatchEvent(new Event('focus'))
            document.dispatchEvent(new Event('visibilitychange'))
            current.loadMore()
        })
        await expect(rejected).resolves.toBe(false)
        expect(control.forgets).toHaveLength(1)
        expect(control.clears).toHaveLength(0)
        expect(control.pages).toHaveLength(2)
        await act(async () => { vi.advanceTimersByTime(500); control.forgets[0]!.pending.resolve(undefined) })
        expect(control.pages[2]!.query).toEqual({ limit: 30, query: 'latest' })
        await settle(2, [item('latest')])
        await settle(1, [item('a')])
        await expect(pending).resolves.toBe(true)
        expect(current.state).toMatchObject({ query: 'latest', items: [item('latest')], writing: false, loading: false })
    })
    it.each(['forget', 'clear'] as const)('keeps %s failure separate, refreshes actual truth and never resends the write', async (operation) => {
        await settle(0, [item('a'), item('b')])
        let pending!: Promise<boolean>
        await act(async () => { pending = operation === 'forget' ? current.forget('a') : current.clear() })
        const reason = new Error('reply lost')
        await act(async () => { if (operation === 'forget') control.forgets[0]!.pending.reject(reason); else control.clears[0]!.reject(reason) })
        expect(current.state.items).toEqual([item('a'), item('b')])
        expect(current.state.count).toBe(2)
        await settle(1, [item('b')], {}, 1)
        await expect(pending).resolves.toBe(false)
        expect(current.state.operationError).toEqual({ kind: operation, reason })
        expect(current.state.error).toBeUndefined()
        expect(control.forgets.length + control.clears.length).toBe(1)
        expect(current.state.items).toEqual([item('b')])
    })
    it('returns true for ok even when its refresh fails, preserving confirmed rows and only the read error', async () => {
        await settle(0, [item('a')])
        let pending!: Promise<boolean>
        await act(async () => { pending = current.clear() })
        await act(async () => { control.clears[0]!.resolve(undefined) })
        const reason = new Error('refresh failed')
        await act(async () => { control.pages[1]!.pending.reject(reason); control.counts[1]!.resolve(0) })
        await expect(pending).resolves.toBe(true)
        expect(current.state.items).toEqual([item('a')])
        expect(current.state.count).toBeUndefined()
        expect(current.state.error).toBe(reason)
        expect(current.state.operationError).toBeUndefined()
    })
    it.each(['forget', 'notification', 'focus'])('keeps the rows added with Load more after a %s', async (cause) => {
        await settle(0, [item('a')], { nextCursor: { updatedAt: 2, id: 'a' } }, 3)
        await act(async () => { current.loadMore() })
        await settle(1, [item('b')], { nextCursor: { updatedAt: 2, id: 'b' } }, 3)
        let pending: Promise<boolean> | undefined
        await act(async () => {
            if (cause === 'forget') { pending = current.forget('a'); control.forgets[0]!.pending.resolve(undefined) }
            else if (cause === 'notification') for (const listener of control.listeners) listener()
            else window.dispatchEvent(new Event('focus'))
        })
        const [first, second] = cause === 'forget' ? ['b', 'c'] as const : ['a', 'b'] as const
        expect(control.pages[2]!.query).toEqual({ limit: 30 })
        await settle(2, [item(first)], { nextCursor: { updatedAt: 2, id: first } }, 2)
        expect(current.state.items).toEqual([item('a'), item('b')])
        expect(control.pages[3]!.query).toEqual({ limit: 30, cursor: { updatedAt: 2, id: first } })
        await act(async () => { control.pages[3]!.pending.resolve({ items: [item(second)], truncated: false }) })
        if (pending) expect(await pending).toBe(true)
        expect(control.pages).toHaveLength(4)
        expect(current.state).toMatchObject({ items: [item(first), item(second)], count: 2, loading: false, writing: false })
    })
    it('starts again with one page after a new search', async () => {
        await settle(0, [item('a')], { nextCursor: { updatedAt: 2, id: 'a' } })
        await act(async () => { current.loadMore() })
        await settle(1, [item('b')])
        await act(async () => { current.search('new'); vi.advanceTimersByTime(200) })
        await settle(2, [item('c')], { nextCursor: { updatedAt: 2, id: 'c' } })
        expect(control.pages).toHaveLength(3)
        expect(current.state.items).toEqual([item('c')])
    })
})

describe('vocabulary lifecycle and page recovery', () => {
    it.each(['success', 'failure'])('prevents old write %s/finally from changing or refreshing the new client', async (outcome) => {
        await settle(0, [item('a')])
        const old = current
        let pending!: Promise<boolean>
        await act(async () => { void current.reload(); pending = current.forget('a') })
        const next = controlledVocabularyClient()
        await render(next.client)
        expect(current.state.count).toBeUndefined()
        await settle(0, [item('new')], {}, 8, next)
        await act(async () => {
            if (outcome === 'success') control.forgets[0]!.pending.resolve(undefined)
            else control.forgets[0]!.pending.reject(new Error('old write'))
        })
        await expect(pending).resolves.toBe(false)
        await settle(1, [item('old')], {}, 99)
        await act(async () => { old.search('ignored'); void old.reload() })
        await expect(old.clear()).resolves.toBe(false)
        expect(next.pages).toHaveLength(1)
        expect(current.state).toMatchObject({ items: [item('new')], query: '', count: 8, loading: false, writing: false })
        expect(current.state.operationError).toBeUndefined()
        expect(control.listeners.size).toBe(0)
    })
    it('invalidates old reads and writes when pageSize changes even with the same client', async () => {
        await settle(0, [item('a')])
        let pending!: Promise<boolean>
        await act(async () => { void current.reload(); pending = current.clear() })
        await render(control.client, 10)
        expect(control.pages[2]!.query).toEqual({ limit: 10 })
        await settle(2, [item('new size')])
        await act(async () => { control.clears[0]!.resolve(undefined) })
        await expect(pending).resolves.toBe(false)
        await settle(1, [item('old')])
        expect(control.pages).toHaveLength(3)
        expect(current.state.items).toEqual([item('new size')])
    })
    it('drops callbacks/timers/subscriptions after unmount while leaving the already sent Worker write alone', async () => {
        await settle(0, [item('a')])
        let pending!: Promise<boolean>
        await act(async () => { pending = current.forget('a'); current.search('pending') })
        const snapshot = current.state
        await act(async () => { root.unmount() })
        mounted = false
        await act(async () => { control.forgets[0]!.pending.resolve(undefined); vi.advanceTimersByTime(500); window.dispatchEvent(new Event('focus')) })
        await expect(pending).resolves.toBe(false)
        expect(control.listeners.size).toBe(0)
        expect(control.pages).toHaveLength(1)
        expect(current.state).toBe(snapshot)
    })
    it('shares initialization and focus/visible reads and ignores hidden transitions', async () => {
        await act(async () => { window.dispatchEvent(new Event('focus')) })
        expect(control.pages).toHaveLength(1)
        expect(current.state.loading).toBe(true)
        await settle(0, [item('old')])
        const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
        await act(async () => { document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('focus')) })
        expect(control.pages).toHaveLength(2)
        visibility.mockReturnValue('visible')
        await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
        expect(control.pages).toHaveLength(2)
        expect(current.state.loading).toBe(false)
        await settle(1, [item('latest')])
        expect(current.state.items).toEqual([item('latest')])
    })
    it('cleans up the first StrictMode lifecycle and retains one active subscription', async () => {
        await act(async () => { current.search('old timer'); root.render(<StrictMode><Harness client={control.client} /></StrictMode>) })
        expect(control.listeners.size).toBe(1)
        expect(vi.getTimerCount()).toBe(0)
        const last = control.pages.length - 1
        await settle(last, [item('current')])
        for (let index = 0; index < last; index += 1) await settle(index, [item('stale')], {}, 99)
        expect(current.state.items).toEqual([item('current')])
    })
})

describe('vocabulary automatic activation recovery', () => {
    it.each(['empty', 'nonempty'])('retains a successful %s snapshot and read-locks paging until fresh truth arrives', async (kind) => {
        const rows = kind === 'empty' ? [] : [item('a')]
        const cursor = kind === 'empty' ? {} : { nextCursor: { updatedAt: 2, id: 'a' }, truncated: true }
        await settle(0, rows, cursor)
        const snapshot = current.state
        vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
        await act(async () => { window.dispatchEvent(new Event('focus')); document.dispatchEvent(new Event('visibilitychange')); current.loadMore() })
        expect(control.pages).toHaveLength(2)
        expect(control.pages[1]!.query).toEqual({ limit: 30 })
        expect(current.state).toBe(snapshot)
        await settle(1, [item('fresh'), item('fresh')], { nextCursor: { updatedAt: 1, id: 'fresh' } }, 3)
        expect(current.state).toMatchObject({ items: [item('fresh')], count: 3, loading: false, truncated: false, nextCursor: { updatedAt: 1, id: 'fresh' } })
    })
    it('does not advance or cancel search debounce, or supersede its foreground read', async () => {
        await settle(0, [item('a')])
        vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
        await act(async () => { current.search('latest'); vi.advanceTimersByTime(199); window.dispatchEvent(new Event('focus')); document.dispatchEvent(new Event('visibilitychange')) })
        expect(control.pages).toHaveLength(1)
        expect(current.state).toMatchObject({ query: 'latest', items: [], loading: true })
        await act(async () => { vi.advanceTimersByTime(1); window.dispatchEvent(new Event('focus')) })
        expect(control.pages).toHaveLength(2)
        expect(control.pages[1]!.query).toEqual({ limit: 30, query: 'latest' })
        await settle(1, [item('latest')])
    })
    it('does not invalidate an appended page already being read', async () => {
        await settle(0, [item('a')], { nextCursor: { updatedAt: 2, id: 'a' } })
        await act(async () => { current.loadMore(); window.dispatchEvent(new Event('focus')) })
        expect(control.pages).toHaveLength(2)
        await settle(1, [item('b')], {}, 2)
        expect(current.state.items).toEqual([item('a'), item('b')])
    })
    it.each(['list', 'count'])('reports a real silent %s failure, keeps rows, and retries in the foreground', async (failure) => {
        await settle(0, [item('a')], { nextCursor: { updatedAt: 2, id: 'a' } })
        await act(async () => { window.dispatchEvent(new Event('focus')) })
        const error = new Error('activation read failed')
        await act(async () => {
            if (failure === 'list') control.pages[1]!.pending.reject(error)
            else control.pages[1]!.pending.resolve({ items: [item('uncommitted')], truncated: false })
            if (failure === 'count') control.counts[1]!.reject(error)
            else control.counts[1]!.resolve(999)
        })
        expect(current.state).toMatchObject({ items: [item('a')], error, loading: false, truncated: false })
        expect(current.state.count).toBeUndefined()
        expect(current.state.nextCursor).toBeUndefined()
        expect(await current.forget('a')).toBe(false)
        await act(async () => { current.loadMore(); void current.reload(); window.dispatchEvent(new Event('focus')) })
        expect(control.pages).toHaveLength(3)
        expect(current.state.loading).toBe(true)
        expect(current.state.error).toBeUndefined()
        await settle(2, [item('restored')])
        expect(current.state).toMatchObject({ items: [item('restored')], count: 1, loading: false })
    })
    it('uses foreground recovery when initialization has failed without a successful snapshot', async () => {
        await act(async () => { control.pages[0]!.pending.reject(new Error('initial')); control.counts[0]!.resolve(0) })
        await act(async () => { window.dispatchEvent(new Event('focus')) })
        expect(current.state).toMatchObject({ items: [], loading: true })
        expect(current.state.error).toBeUndefined()
        await settle(1, [])
        await act(async () => { window.dispatchEvent(new Event('focus')) })
        expect(current.state).toMatchObject({ items: [], loading: false, count: 0 })
        await settle(2, [])
    })
    it.each(['success', 'failure', 'count failure'])('rejects a late silent %s after a new query invalidates it synchronously', async (outcome) => {
        await settle(0, [item('a')])
        await act(async () => { window.dispatchEvent(new Event('focus')); current.search('latest') })
        await act(async () => {
            if (outcome === 'failure') control.pages[1]!.pending.reject(new Error('late list'))
            else control.pages[1]!.pending.resolve({ items: [item('late')], truncated: false })
            if (outcome === 'count failure') control.counts[1]!.reject(new Error('late count'))
            else control.counts[1]!.resolve(999)
        })
        expect(current.state).toMatchObject({ items: [], query: 'latest', loading: true, count: 1 })
        expect(current.state.error).toBeUndefined()
        await act(async () => { vi.advanceTimersByTime(200) })
        await settle(2, [item('latest')])
    })
    it.each(['reload', 'notification'])('gives explicit %s priority over silent recovery and its late errors', async (intent) => {
        await settle(0, [item('a')])
        await act(async () => {
            window.dispatchEvent(new Event('focus'))
            if (intent === 'reload') void current.reload()
            else for (const listener of control.listeners) listener()
        })
        expect(current.state.loading).toBe(true)
        expect(control.pages).toHaveLength(3)
        await settle(2, [item('fresh')])
        await act(async () => { control.pages[1]!.pending.reject(new Error('late automatic')); control.counts[1]!.resolve(999) })
        expect(current.state).toMatchObject({ items: [item('fresh')], loading: false, count: 1 })
        expect(current.state.error).toBeUndefined()
    })
    it('defers activation through a write and preserves its failure across subsequent silent reads', async () => {
        await settle(0, [item('a')])
        vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
        let operation!: Promise<boolean>
        await act(async () => { window.dispatchEvent(new Event('focus')); operation = current.forget('a'); window.dispatchEvent(new Event('focus')); document.dispatchEvent(new Event('visibilitychange')) })
        expect(control.pages).toHaveLength(2)
        await settle(1, [item('late')], {}, 999)
        expect(current.state.items).toEqual([item('a')])
        const error = new Error('write failed')
        await act(async () => { control.forgets[0]!.pending.reject(error) })
        await act(async () => { window.dispatchEvent(new Event('focus')) })
        expect(control.pages).toHaveLength(3)
        await settle(2, [item('a')])
        expect(await operation).toBe(false)
        await act(async () => { window.dispatchEvent(new Event('focus')) })
        expect(current.state).toMatchObject({ loading: false, operationError: { kind: 'forget', reason: error } })
        await settle(3, [item('a')])
        expect(current.state.operationError).toEqual({ kind: 'forget', reason: error })
    })
    it.each(['client', 'pageSize'])('starts a fresh foreground lifecycle on %s replacement and rejects old silent callbacks', async (replacement) => {
        await settle(0, [item('a')])
        const old = current
        await act(async () => { window.dispatchEvent(new Event('focus')) })
        const next = replacement === 'client' ? controlledVocabularyClient() : control
        await render(next.client, replacement === 'pageSize' ? 10 : 30)
        expect(current.state).toMatchObject({ loading: true, items: [] })
        const index = replacement === 'client' ? 0 : 2
        expect(next.pages[index]!.query.limit).toBe(replacement === 'pageSize' ? 10 : 30)
        await settle(index, [item('new')], {}, 1, next)
        await act(async () => { control.pages[1]!.pending.resolve({ items: [item('old')], truncated: false }); control.counts[1]!.reject(new Error('old lifecycle')); void old.reload() })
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
        await settle(1, [item('late')], {}, 999)
        await act(async () => { window.dispatchEvent(new Event('focus')) })
        expect(current.state).toBe(snapshot)
        expect(control.listeners.size).toBe(0)
        expect(control.pages).toHaveLength(2)
    })
})
