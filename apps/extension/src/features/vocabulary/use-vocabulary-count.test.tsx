import { act, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { VocabularyClient } from '../../platform/chrome/runtime/vocabulary-client'
import { controlledVocabularyClient } from '../../test-utils/vocabulary'
import { useVocabularyCount } from './use-vocabulary-count'

let root: Root
let element: HTMLDivElement
let mounted: boolean
let current: ReturnType<typeof useVocabularyCount>
let control: ReturnType<typeof controlledVocabularyClient>
function Harness({ client }: { client: VocabularyClient }) { current = useVocabularyCount(client); return null }
async function render(client = control.client) { await act(async () => { root.render(<Harness client={client} />) }) }
beforeEach(async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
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
})

describe('Options vocabulary count ownership', () => {
    it.each(['success', 'failure'])('ignores older count %s after a newer count has completed', async (outcome) => {
        expect(current.state).toEqual({ loading: true, writing: false })
        await act(async () => { void current.reload() })
        await act(async () => { control.counts[1]!.resolve(0) })
        await act(async () => { if (outcome === 'success') control.counts[0]!.resolve(9); else control.counts[0]!.reject(new Error('stale')) })
        expect(current.state).toEqual({ count: 0, loading: false, writing: false })
    })
    it('refuses clear while unknown, empty, reading or in a current read error; Retry clears the error', async () => {
        await expect(current.clear()).resolves.toBe(false)
        await act(async () => { control.counts[0]!.resolve(0) })
        await expect(current.clear()).resolves.toBe(false)
        await act(async () => { void current.reload() })
        await expect(current.clear()).resolves.toBe(false)
        await act(async () => { control.counts[1]!.reject(new Error('read')) })
        expect(current.state.count).toBeUndefined()
        await expect(current.clear()).resolves.toBe(false)
        expect(control.clears).toHaveLength(0)
        await act(async () => { void current.reload(); control.counts[2]!.resolve(2) })
        expect(current.state).toEqual({ count: 2, loading: false, writing: false })
    })
    it('invalidates pre-clear counts, rejects duplicate writes and refreshes without notification, including concurrent additions', async () => {
        await act(async () => { void current.reload(); control.counts[1]!.resolve(2) })
        let pending!: Promise<boolean>
        let duplicate!: Promise<boolean>
        await act(async () => { pending = current.clear(); duplicate = current.clear() })
        await expect(duplicate).resolves.toBe(false)
        expect(current.state).toMatchObject({ count: 2, loading: true, writing: true })
        await act(async () => { control.counts[0]!.resolve(9) })
        expect(current.state.count).toBe(2)
        expect(current.state.writing).toBe(true)
        await act(async () => { control.clears[0]!.resolve(undefined) })
        expect(control.counts).toHaveLength(3)
        await act(async () => { control.counts[2]!.resolve(1) })
        await expect(pending).resolves.toBe(true)
        expect(current.state).toEqual({ count: 1, loading: false, writing: false })
        expect(control.clears).toHaveLength(1)
    })
    it.each(['success', 'failure'])('defers notifications/focus/visible while clear is pending and refreshes on %s', async (outcome) => {
        await act(async () => { control.counts[0]!.resolve(2) })
        vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
        let pending!: Promise<boolean>
        await act(async () => {
            pending = current.clear()
            for (const listener of control.listeners) listener()
            window.dispatchEvent(new Event('focus'))
            document.dispatchEvent(new Event('visibilitychange'))
        })
        expect(control.counts).toHaveLength(1)
        const reason = new Error('reply lost')
        await act(async () => { if (outcome === 'success') control.clears[0]!.resolve(undefined); else control.clears[0]!.reject(reason) })
        expect(control.counts).toHaveLength(2)
        await act(async () => { control.counts[1]!.resolve(0) })
        await expect(pending).resolves.toBe(outcome === 'success')
        expect(current.state.count).toBe(0)
        expect(current.state.operationError).toBe(outcome === 'success' ? undefined : reason)
        expect(current.state.error).toBeUndefined()
        expect(control.clears).toHaveLength(1)
    })
    it('keeps successful clear true when count refresh fails and retries only the read', async () => {
        await act(async () => { control.counts[0]!.resolve(2) })
        let pending!: Promise<boolean>
        await act(async () => { pending = current.clear() })
        await act(async () => { control.clears[0]!.resolve(undefined) })
        const reason = new Error('count failed')
        await act(async () => { control.counts[1]!.reject(reason) })
        await expect(pending).resolves.toBe(true)
        expect(current.state).toEqual({ loading: false, writing: false, error: reason })
        await act(async () => { void current.reload(); control.counts[2]!.resolve(0) })
        expect(current.state).toEqual({ count: 0, loading: false, writing: false })
        expect(control.clears).toHaveLength(1)
    })
    it.each(['success', 'failure'])('ignores old clear %s/finally while a new client owns a second pending clear', async (outcome) => {
        await act(async () => { control.counts[0]!.resolve(2) })
        const old = current
        let pending!: Promise<boolean>
        await act(async () => { pending = current.clear() })
        const next = controlledVocabularyClient()
        await render(next.client)
        await act(async () => { next.counts[0]!.resolve(3) })
        let newWrite!: Promise<boolean>
        await act(async () => { newWrite = current.clear() })
        await act(async () => { if (outcome === 'success') control.clears[0]!.resolve(undefined); else control.clears[0]!.reject(new Error('old failure')) })
        await expect(pending).resolves.toBe(false)
        await expect(old.clear()).resolves.toBe(false)
        expect(current.state).toMatchObject({ count: 3, writing: true })
        expect(next.counts).toHaveLength(1)
        await act(async () => { next.clears[0]!.resolve(undefined) })
        await act(async () => { next.counts[1]!.resolve(0) })
        await expect(newWrite).resolves.toBe(true)
        expect(current.state.operationError).toBeUndefined()
        expect(control.listeners.size).toBe(0)
    })
    it('cleans up after unmount and invalidates old count successes and write callbacks', async () => {
        await act(async () => { void current.reload(); control.counts[1]!.resolve(2) })
        let pending!: Promise<boolean>
        await act(async () => { pending = current.clear() })
        const snapshot = current.state
        await act(async () => { root.unmount() })
        mounted = false
        await act(async () => { control.counts[0]!.resolve(9); control.clears[0]!.resolve(undefined); window.dispatchEvent(new Event('focus')) })
        await expect(pending).resolves.toBe(false)
        expect(current.state).toBe(snapshot)
        expect(control.counts).toHaveLength(2)
        expect(control.listeners.size).toBe(0)
    })
    it('recovers on focus/visible with latest generations and cleans StrictMode subscriptions', async () => {
        const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
        await act(async () => { document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('focus')) })
        visibility.mockReturnValue('visible')
        await act(async () => { document.dispatchEvent(new Event('visibilitychange')); control.counts[2]!.resolve(1) })
        await act(async () => { control.counts[1]!.reject(new Error('stale')); control.counts[0]!.resolve(9) })
        expect(current.state).toEqual({ count: 1, loading: false, writing: false })
        await act(async () => { root.render(<StrictMode><Harness client={control.client} /></StrictMode>) })
        expect(control.listeners.size).toBe(1)
        const last = control.counts.length - 1
        await act(async () => { control.counts[last]!.resolve(0); control.counts[last - 1]!.resolve(8) })
        expect(current.state).toEqual({ count: 0, loading: false, writing: false })
    })
})
