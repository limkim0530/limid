import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TranslationPortClient, TranslationStreamHandlers } from '../../platform/chrome/runtime/translation-port-client'
import { useTranslation } from './use-translation'

const input = { text: 'Hello', sourceLanguage: 'en', targetLanguage: 'ja' }
let root: Root
let element: HTMLDivElement
let current: ReturnType<typeof useTranslation>
let callbacks: TranslationStreamHandlers[]
let client: TranslationPortClient
const cancelled = vi.fn()
const disposed = vi.fn()

beforeEach(async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    callbacks = []
    cancelled.mockClear()
    disposed.mockClear()
    client = { start: (_payload, handlers) => { callbacks.push(handlers); return { requestId: String(callbacks.length), cancel: cancelled } }, dispose: disposed }
    element = document.createElement('div')
    document.body.append(element)
    root = createRoot(element)
    function Harness() { current = useTranslation(client); return <span>{current.state.text}</span> }
    await act(async () => { root.render(<Harness />) })
})

afterEach(async () => {
    await act(async () => { root.unmount() })
    element.remove()
})

describe('shared translation lifecycle', () => {
    it('captures independent whitelisted input and transport ranges before starting', async () => {
        const sent = vi.spyOn(client, 'start')
        const value = { ...input, text: 'The bank is open.', actionId: 'translate', contextualLookup: { start: 4, end: 8, secret: 'stripped' }, prompt: 'stripped' }
        await act(async () => { current.start(value) })
        value.contextualLookup.end = 15
        const transport = sent.mock.calls[0]![0]
        expect(transport).toEqual({ ...input, text: 'The bank is open.', actionId: 'translate', contextualLookup: { start: 4, end: 8 } })
        expect(current.getState().input).toEqual(transport)
        transport.contextualLookup!.end = 10
        expect(current.getState().input?.contextualLookup).toEqual({ start: 4, end: 8 })
    })
    it('keeps current save warnings through local terminal restore and clears them on a new task', async () => {
        await act(async () => { current.start(input) })
        const old = callbacks[0]!
        await act(async () => { old.onCompleted({ text: 'usable', historyWarning: 'history-capacity', truncated: true }) })
        const cached = current.getState()
        expect(cached).toMatchObject({ outputRenderingFormat: 'inherit' as const, status: 'completed', historyWarning: 'history-capacity', text: 'usable' })
        await act(async () => { current.restore({ outputRenderingFormat: 'inherit' as const, result: 'another snapshot', status: 'completed' }) })
        expect(current.state.historyWarning).toBeUndefined()
        await act(async () => { current.restore({ ...cached, status: 'completed' }) })
        expect(current.state.historyWarning).toBe('history-capacity')
        await act(async () => { current.start({ ...input, text: 'new task' }); old.onCompleted({ text: 'late old', historyWarning: 'history-failed' }) })
        expect(current.state.historyWarning).toBeUndefined()
        expect(current.state.status).toBe('connecting')
        await act(async () => { callbacks[1]!.onCompleted({ text: 'saved', historyId: 'h1' }) })
        expect(current.state.historyWarning).toBeUndefined()
        expect(current.state.historyId).toBe('h1')
    })
    it('ignores late old deltas and completion after cancel and retry', async () => {
        await act(async () => { current.start(input) })
        const old = callbacks[0]!
        await act(async () => { old.onDelta('Old'); current.cancel() })
        expect(current.state.status).toBe('cancelled')
        await act(async () => { current.start(input) })
        const next = callbacks[1]!
        await act(async () => { next.onDelta('New'); old.onDelta('stale'); old.onCompleted({ text: 'wrong' }) })
        expect(current.state.text).toBe('New')
        expect(current.busy).toBe(true)
        await act(async () => { next.onCompleted({ text: 'New result' }) })
        expect(current.state).toMatchObject({ outputRenderingFormat: 'inherit' as const, status: 'completed', text: 'New result' })
        expect(current.state.truncated).toBe(false)
        expect(cancelled).toHaveBeenCalledTimes(1)
    })

    it('carries the truncated flag and clears it on the next run', async () => {
        await act(async () => { current.start(input) })
        await act(async () => { callbacks[0]!.onCompleted({ text: 'cut', truncated: true, historyId: 'h' }) })
        expect(current.state).toMatchObject({ outputRenderingFormat: 'inherit' as const, status: 'completed', text: 'cut', truncated: true, historyId: 'h' })
        await act(async () => { current.start(input) })
        expect(current.state.truncated).toBeUndefined()
        expect(current.state.historyId).toBeUndefined()
    })

    it('restoring a snapshot cancels an existing request without starting a new one', async () => {
        await act(async () => { current.start(input) })
        await act(async () => { current.restore({ outputRenderingFormat: 'inherit' as const, result: 'Transferred result', status: 'cancelled' }); callbacks[0]!.onCompleted({ text: 'old' }) })
        expect(current.state).toEqual({ outputRenderingFormat: 'inherit' as const, status: 'cancelled', text: 'Transferred result' })
        expect(callbacks).toHaveLength(1)
        expect(cancelled).toHaveBeenCalledTimes(1)
    })

    it('restores local terminal metadata and original input without opening a port', async () => {
        const local = {
            outputRenderingFormat: 'inherit' as const,
            status: 'failed' as const, text: 'partial', input,
            error: { code: 'NETWORK_FAILED' as const, message: 'Safe failure', retryable: true },
            resolution: { language: { targetLanguage: 'zh-Hans', sourceKind: 'unknown' as const }, outputRenderingFormat: 'inherit' as const, providerId: 'p', modelId: 'm', actionId: 'translate', effectivePreferences: { reasoning: { mode: 'provider-default' as const } }, warnings: [] },
            usage: { outputTokens: 2 }, historyId: 'h', truncated: true,
        }
        await act(async () => { current.restore(local) })
        expect(current.state).toEqual(local)
        expect(callbacks).toHaveLength(0)
        local.input.text = 'mutated'
        expect(current.state.input?.text).toBe('Hello')
        local.input.text = 'Hello'
    })

    it('exposes the latest partial output before a React render and preserves false versus unknown on restore', async () => {
        await act(async () => {
            current.start(input)
            callbacks[0]!.onDelta('latest')
            expect(current.getState().text).toBe('latest')
        })
        await act(async () => { current.restore({ outputRenderingFormat: 'inherit' as const, status: 'completed', result: 'known', resultTruncated: false }) })
        expect(current.state.truncated).toBe(false)
        await act(async () => { current.restore({ outputRenderingFormat: 'inherit' as const, status: 'completed', result: 'legacy' }) })
        expect(current.state.truncated).toBeUndefined()
    })

    it('keeps partial output on failure and does not accept events after terminal state', async () => {
        await act(async () => { current.start(input) })
        await act(async () => { callbacks[0]!.onDelta('Partial'); callbacks[0]!.onFailed({ code: 'STREAM_INTERRUPTED', message: 'Interrupted', retryable: true }); callbacks[0]!.onDelta('late') })
        expect(current.state).toMatchObject({ outputRenderingFormat: 'inherit' as const, text: 'Partial', status: 'failed' })
    })

    it('prevents a double start and disposes the port on unmount', async () => {
        await act(async () => { current.start(input); current.start(input) })
        expect(callbacks).toHaveLength(1)
        await act(async () => { root.unmount() })
        expect(cancelled).toHaveBeenCalledTimes(1)
        expect(disposed).toHaveBeenCalledTimes(1)
    })
})


describe('captured result output format', () => {
    it.each(['inherit', 'text', 'markdown'] as const)('retains %s synchronously, through all terminal states, restoration and late attempts', async format => {
        for (const terminal of ['completed', 'cancelled', 'failed'] as const) {
            await act(async () => { current.start(input) })
            const active = callbacks.at(-1)!
            const resolved = { language: { targetLanguage: 'zh-Hans', sourceKind: 'unknown' as const }, providerId: 'p', modelId: 'm', actionId: 'translate', outputRenderingFormat: format, effectivePreferences: { reasoning: { mode: 'provider-default' as const } }, warnings: [] }
            await act(async () => {
                active.onStarted?.()
                expect(current.getState()).toMatchObject({ text: '', outputRenderingFormat: 'inherit' })
                active.onResolved?.(resolved)
                active.onDelta('**raw**\n<script>literal</script>')
                expect(current.getState().outputRenderingFormat).toBe(format)
                resolved.outputRenderingFormat = format === 'text' ? 'markdown' : 'text'
                if (terminal === 'completed') active.onCompleted({ text: '**raw**\n<script>literal</script>' })
                else if (terminal === 'cancelled') active.onCancelled()
                else active.onFailed({ code: 'NETWORK_FAILED', message: 'Safe failure', retryable: true })
            })
            const result = current.getState()
            expect(result).toMatchObject({ status: terminal, outputRenderingFormat: format, input })
            expect(result.resolution?.outputRenderingFormat).toBe(format)
            expect(result.input).not.toHaveProperty('outputRenderingFormat')
            await act(async () => { current.restore({ ...result, status: terminal }); active.onResolved?.(resolved) })
            expect(current.getState().outputRenderingFormat).toBe(format)
            await act(async () => {
                current.start(input)
                active.onResolved?.(resolved)
                active.onDelta('late')
                expect(current.getState()).toMatchObject({ status: 'connecting', text: '', outputRenderingFormat: 'inherit' })
                current.cancel()
            })
        }
    })
    it('keeps new empty and local configuration failure results explicitly inherited', async () => {
        expect(current.getState()).toMatchObject({ status: 'idle', text: '', outputRenderingFormat: 'inherit' })
        await act(async () => { current.restore({ status: 'completed', result: 'old', outputRenderingFormat: 'markdown' }) })
        await act(async () => { current.fail({ code: 'CONFIG_INVALID', message: 'Choose a provider', retryable: false }) })
        expect(current.getState()).toMatchObject({ status: 'failed', text: '', outputRenderingFormat: 'inherit' })
        expect(current.getState().resolution).toBeUndefined()
        expect(current.getState()).not.toHaveProperty('input')
        await act(async () => { current.fail({ code: 'CONFIG_INVALID', message: 'Refused', retryable: true }, input) })
        expect(current.getState()).toMatchObject({ status: 'failed', text: '', input })
    })
})
