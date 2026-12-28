import type { VocabularyItemV1 } from '@limid/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { collectSourceLanguage } from './collect-language'
import { useCollect, type CollectClient, type UseCollectOptions } from './use-collect'

const item: VocabularyItemV1 = {
    schemaVersion: 1, id: 'v1', dedupeKey: 'a'.repeat(64), term: 'serendipity', description: 'explained',
    sourceLanguage: 'auto', targetLanguage: 'zh-Hans', createdAt: 1, updatedAt: 2, reviewCount: 0,
}

interface Deferred<T> { promise: Promise<T>; resolve: (value: T) => void; reject: (reason: unknown) => void }
function deferred<T>(): Deferred<T> {
    let resolve!: (value: T) => void
    let reject!: (reason: unknown) => void
    const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
    return { promise, resolve, reject }
}

let root: Root
let element: HTMLDivElement
let current: ReturnType<typeof useCollect>
let saved: VocabularyItemV1 | undefined
let listeners: (() => void)[]
let pendingCollect: Deferred<{ item: VocabularyItemV1; created: boolean }> | undefined
let calls: string[]
let client: CollectClient
let rerender: (options: Partial<UseCollectOptions>) => Promise<void>

const base: UseCollectOptions = { term: 'serendipity', description: 'explained', ready: true, sourceLanguage: 'auto', targetLanguage: 'zh-Hans' }

beforeEach(async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    saved = undefined
    listeners = []
    calls = []
    pendingCollect = undefined
    client = {
        lookup: async (term, sourceLanguage) => { calls.push(`lookup:${term}:${sourceLanguage}`); return saved },
        collect: (entry) => {
            calls.push(`collect:${entry.term}`)
            pendingCollect = deferred()
            return pendingCollect.promise
        },
        forget: async (id) => { calls.push(`forget:${id}`); saved = undefined },
        subscribe: (listener) => { listeners.push(listener); return () => { listeners = listeners.filter((l) => l !== listener) } },
    }
    element = document.createElement('div')
    document.body.append(element)
    root = createRoot(element)
    function Harness(props: UseCollectOptions) { current = useCollect(client, props); return <span>{current.state.status}</span> }
    rerender = async (options) => { await act(async () => { root.render(<Harness {...base} {...options} />) }) }
    await rerender({})
})

afterEach(async () => {
    await act(async () => { root.unmount() })
    element.remove()
})

describe('useCollect', () => {
    it.each(['success', 'failure'])('does not show late old collection %s on another task', async (outcome) => {
        const toggling = current.toggle()
        await act(async () => { await Promise.resolve() })
        const old = pendingCollect!
        await rerender({ term: 'another', description: 'new result', taskVersion: 1 })
        expect(current.state.status).toBe('unsaved')
        await act(async () => {
            if (outcome === 'success') old.resolve({ item, created: true })
            else old.reject(new Error('Old task failed'))
            await toggling
        })
        expect(current.state).toEqual({ status: 'unsaved' })
    })

    it('invalidates an old collection even when the next task has the same word and result', async () => {
        const toggling = current.toggle()
        await act(async () => { await Promise.resolve() })
        const old = pendingCollect!
        await act(async () => { current.reset() })
        await rerender({ taskVersion: 2 })
        await act(async () => { old.resolve({ item, created: true }); await toggling })
        expect(current.state).toEqual({ status: 'unsaved' })
        expect(calls.filter((call) => call.startsWith('lookup'))).toHaveLength(2)
    })
    it('is unavailable for sentences, empty results and while not ready', async () => {
        await rerender({ term: 'a whole sentence\nwith a break' })
        expect(current.collectable).toBe(false)
        expect(current.state.status).toBe('unavailable')
        await rerender({ description: '' })
        expect(current.state.status).toBe('unavailable')
        await rerender({ ready: false })
        expect(current.state.status).toBe('unavailable')
        expect(calls.filter((call) => call.startsWith('lookup'))).toHaveLength(1)
    })

    it('looks the term up once ready and toggles between saved and unsaved', async () => {
        expect(current.state.status).toBe('unsaved')
        expect(calls).toEqual(['lookup:serendipity:auto'])
        const toggling = current.toggle()
        await act(async () => { await Promise.resolve() })
        expect(current.state.status).toBe('busy')
        await act(async () => { pendingCollect!.resolve({ item, created: true }); await toggling })
        expect(current.state).toEqual({ status: 'saved', item })
        saved = item
        await act(async () => { await current.toggle() })
        expect(calls).toContain('forget:v1')
        expect(current.state.status).toBe('unsaved')
    })

    it('checks again when the same word is shown in another language', async () => {
        saved = item
        await rerender({ sourceLanguage: 'en' })
        expect(current.state.status).toBe('saved')
        saved = undefined
        await rerender({ sourceLanguage: 'de' })
        expect(calls.slice(1)).toEqual(['lookup:serendipity:en', 'lookup:serendipity:de'])
        expect(current.state.status).toBe('unsaved')
    })

    it('saves in the shown language, except for a looked-up word in another script', () => {
        const input = { text: '这台 device 很好', sourceLanguage: 'auto', targetLanguage: 'en' }
        const language = { targetLanguage: 'en', sourceLanguage: 'zh-Hans', sourceKind: 'assumed' as const }
        expect(collectSourceLanguage({ input, language })).toBe('zh-Hans')
        expect(collectSourceLanguage({ input: { ...input, contextualLookup: { start: 3, end: 9 } }, language })).toBe('auto')
        expect(collectSourceLanguage({ input: { ...input, contextualLookup: { start: 0, end: 2 } }, language })).toBe('zh-Hans')
        expect(collectSourceLanguage({ input: { ...input, sourceLanguage: 'de' } })).toBe('de')
        expect(collectSourceLanguage({ input, language: { targetLanguage: 'en', sourceKind: 'unknown' } })).toBe('auto')
        expect(collectSourceLanguage({}, 'fr')).toBe('fr')
    })

    it('replays a change notification that arrives during a toggle instead of stranding the button', async () => {
        const toggling = current.toggle()
        await act(async () => { await Promise.resolve() })
        expect(current.state.status).toBe('busy')
        // The worker bumps the revision before it replies; the page sees the change first.
        saved = item
        await act(async () => { for (const listener of listeners) listener() })
        expect(current.state.status).toBe('busy')
        await act(async () => { pendingCollect!.resolve({ item, created: true }); await toggling })
        expect(current.state).toEqual({ status: 'saved', item })
        expect(calls.filter((call) => call.startsWith('lookup'))).toHaveLength(2)
    })

    it('reflects saves made on another surface and keeps the previous state on failure', async () => {
        saved = item
        await act(async () => { for (const listener of listeners) listener() })
        expect(current.state).toEqual({ status: 'saved', item })
        const failure = new Error('The vocabulary could not be updated.')
        client.forget = async () => { throw failure }
        await act(async () => { await current.toggle() })
        // The raw failure is kept; the surface localizes it.
        expect(current.state).toEqual({ status: 'saved', item, error: failure })
    })
})
