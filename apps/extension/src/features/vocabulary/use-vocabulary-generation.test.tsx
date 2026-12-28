import type { VocabularyGenerationWord } from '@limid/contracts'
import { act, StrictMode, useLayoutEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { VocabularyClient } from '../../platform/chrome/runtime/vocabulary-client'
import { deferred, type Deferred } from '../../test-utils/vocabulary'
import { useVocabularyGeneration } from './use-vocabulary-generation'

const word = (id: string, sourceLanguage = 'en'): VocabularyGenerationWord => ({ id, term: id, sourceLanguage, reviewCount: 3 })
function control() {
    const reads: Deferred<VocabularyGenerationWord[]>[] = []
    const listeners = new Set<() => void>()
    const client: Pick<VocabularyClient, 'generationWords' | 'subscribe'> = {
        generationWords: vi.fn(() => { const pending = deferred<VocabularyGenerationWord[]>(); reads.push(pending); return pending.promise }),
        subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener) } },
    }
    return { reads, listeners, client }
}
let root: Root, element: HTMLDivElement, source: ReturnType<typeof control>, mounted: boolean
let current: ReturnType<typeof useVocabularyGeneration>
let layout: (() => void) | undefined
let defaults: { sourceLanguage: string; targetLanguage: string }
const invalidated = vi.fn()
function Harness({ client }: { client: typeof source.client }) {
    current = useVocabularyGeneration({ client, getDefaults: () => defaults, onInvalidate: invalidated })
    useLayoutEffect(() => { layout?.() })
    return <span>{current.view?.phase}</span>
}
async function render(client = source.client, strict = false) { await act(async () => { root.render(strict ? <StrictMode><Harness client={client} /></StrictMode> : <Harness client={client} />) }) }
beforeEach(async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    source = control(); mounted = true; layout = undefined
    defaults = { sourceLanguage: 'auto', targetLanguage: 'zh-Hans' }
    invalidated.mockClear()
    element = document.createElement('div'); document.body.append(element); root = createRoot(element)
    await render()
})
afterEach(async () => { if (mounted) await act(async () => root.unmount()); element.remove(); vi.restoreAllMocks() })

describe('explicit writing preview lifetime', () => {
    it('does no read at ordinary mount or StrictMode setup, opens once and accepts all visible words', async () => {
        await render(source.client, true)
        expect(source.reads).toHaveLength(0)
        await act(async () => { current.open(); current.open() })
        expect(source.reads).toHaveLength(1)
        expect(current.view?.phase).toBe('loading')
        await act(async () => source.reads[0]!.resolve([word('first'), word('second')]))
        expect(current.view).toMatchObject({ mode: 'big-bang', targetLanguage: 'en', loaded: true, phase: 'ready' })
        const selection = current.capture()!
        expect(selection).toMatchObject({ text: 'first\nsecond', actionId: 'big-bang', sourceLanguage: 'en', targetLanguage: 'en' })
        expect(selection.current()).toBe(true)
    })
    it.each(['success', 'failure'])('does not let old %s or cleanup overwrite a newer open', async (outcome) => {
        await act(async () => current.open())
        await act(async () => { current.close(); current.open() })
        await act(async () => { if (outcome === 'success') source.reads[0]!.resolve([word('old')]); else source.reads[0]!.reject(new Error('old failure')) })
        expect(current.view).toMatchObject({ phase: 'loading', items: [], loaded: false })
        expect(current.view?.error).toBeUndefined()
        await act(async () => source.reads[1]!.resolve([word('new')]))
        expect(current.capture()?.text).toBe('new')
    })
    it.each(['success', 'failure'])('cancels a read synchronously and ignores its late %s during refresh', async (outcome) => {
        await act(async () => current.open())
        await act(async () => { current.cancel(); void current.refresh() })
        await act(async () => { if (outcome === 'success') source.reads[0]!.resolve([word('cancelled')]); else source.reads[0]!.reject(new Error('cancelled error')) })
        expect(current.view?.phase).toBe('loading')
        await act(async () => source.reads[1]!.resolve([word('refreshed')]))
        expect(current.capture()?.text).toBe('refreshed')
    })
    it.each(['success', 'failure'])('retires a replaced client before passive cleanup and ignores old %s', async (outcome) => {
        await act(async () => current.open())
        const previous = current
        const next = control()
        layout = () => { expect(previous.capture()).toBeUndefined(); previous.open() }
        await render(next.client)
        layout = undefined
        expect(current.view).toBeUndefined()
        expect(source.reads).toHaveLength(1)
        await act(async () => current.open())
        await act(async () => { if (outcome === 'success') source.reads[0]!.resolve([word('old-client')]); else source.reads[0]!.reject(new Error('old-client failure')) })
        expect(current.view?.phase).toBe('loading')
        await act(async () => next.reads[0]!.resolve([word('new-client')]))
        expect(current.capture()?.text).toBe('new-client')
        expect(source.listeners.size).toBe(0)
    })
    it('ends loading on a change notification and requires an explicit refresh', async () => {
        await act(async () => current.open())
        await act(async () => { for (const listener of source.listeners) listener() })
        expect(current.view).toMatchObject({ phase: 'cancelled', stale: true, loaded: false })
        expect(source.reads).toHaveLength(1)
        await act(async () => source.reads[0]!.resolve([word('obsolete')]))
        expect(current.view?.items).toEqual([])
        await act(async () => { void current.refresh() })
        await act(async () => source.reads[1]!.resolve([word('fresh')]))
        expect(current.capture()?.text).toBe('fresh')
    })
    it('keeps deleted visible terms and the user language until explicit refresh, without automatic requests', async () => {
        await act(async () => current.open())
        await act(async () => source.reads[0]!.resolve([word('saved'), word('later-deleted')]))
        const before = current.capture()!
        await act(async () => { current.mode('make-sentences'); current.language('ja'); current.toggle('saved', false) })
        expect(before.current()).toBe(false)
        const selected = current.capture()!
        await act(async () => { for (const listener of source.listeners) listener() })
        expect(selected.current()).toBe(false)
        expect(current.capture()).toMatchObject({ text: 'later-deleted', actionId: 'make-sentences', targetLanguage: 'ja' })
        expect(source.reads).toHaveLength(1)
        await act(async () => { void current.refresh() })
        await act(async () => source.reads[1]!.resolve([word('latest', 'fr')]))
        expect(current.capture()).toMatchObject({ text: 'latest', sourceLanguage: 'fr', targetLanguage: 'ja', actionId: 'make-sentences' })
    })
    it.each(['auto', 'fr'])('defaults mixed words from source=%s, requires one selected word and derives the selected source', async (sourceLanguage) => {
        defaults.sourceLanguage = sourceLanguage
        await act(async () => current.open())
        await act(async () => source.reads[0]!.resolve([word('english'), word('japanese', 'ja')]))
        expect(current.capture()).toMatchObject({ sourceLanguage: 'auto', targetLanguage: sourceLanguage === 'auto' ? 'zh-Hans' : 'fr' })
        await act(async () => current.toggle('japanese', false))
        expect(current.capture()?.sourceLanguage).toBe('en')
        await act(async () => { current.toggle('english', false); current.language('auto') })
        expect(current.capture()).toBeUndefined()
        expect(current.view?.targetLanguage).not.toBe('auto')
    })
    it('rejects a malformed successful projection and permits an explicit retry', async () => {
        await act(async () => current.open())
        await act(async () => source.reads[0]!.resolve([word('same'), word('same')]))
        expect(current.view?.phase).toBe('failed')
        expect(current.capture()).toBeUndefined()
        await act(async () => { void current.refresh() })
        await act(async () => source.reads[1]!.resolve([]))
        expect(current.view).toMatchObject({ phase: 'ready', loaded: true, items: [] })
    })
    it('does not adopt terminals after unmount', async () => {
        await act(async () => current.open())
        const before = invalidated.mock.calls.length
        await act(async () => root.unmount()); mounted = false
        await act(async () => source.reads[0]!.resolve([word('late')]))
        expect(invalidated).toHaveBeenCalledTimes(before)
        expect(source.listeners.size).toBe(0)
        expect(current.capture()).toBeUndefined()
    })
})
