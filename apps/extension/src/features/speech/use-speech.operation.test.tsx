import type { SpeechSettings } from '@limid/contracts'
import { act, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SpeechError, type SpeechFailureReason } from '../../platform/web-speech/web-speech-synthesizer'
import { recordingSpeech } from '../../test-utils/speech'
import { useSpeech, type SpeechOperation } from './use-speech'

let root: Root, element: HTMLDivElement, recording: ReturnType<typeof recordingSpeech>, current: ReturnType<typeof useSpeech>
let settings: SpeechSettings
function Harness() { current = useSpeech(recording.synthesizer, settings); return <span>{current.state.status}</span> }
const render = async (strict = false) => { await act(async () => root.render(strict ? <StrictMode><Harness /></StrictMode> : <Harness />)) }
beforeEach(async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    recording = recordingSpeech()
    settings = { rate: 1, voices: [{ language: 'fr', voiceURI: 'first' }] }
    element = document.createElement('div'); document.body.append(element); root = createRoot(element)
    await render()
})
afterEach(async () => { await act(async () => root.unmount()); element.remove() })

describe('synchronous speech operation ownership', () => {
    it('publishes before React and makes an old expected stop a no-op for the new target', async () => {
        let first!: SpeechOperation, second!: SpeechOperation
        await act(async () => {
            first = current.speak('inline:word:1', 'bonjour', 'fr')
            expect(current.state.status).toBe('idle')
            expect(current.getState()).toMatchObject({ status: 'speaking', operation: first })
            second = current.speak('result', 'whole result', 'en')
            current.stop(first)
            expect(current.getState().operation).toBe(second)
        })
        expect(first).not.toBe(second)
        expect(recording.requests.map(item => item.signal.aborted)).toEqual([true, false])
        await act(async () => recording.requests[0]!.pending.reject(new Error('sk-private')))
        expect(current.getState().operation).toBe(second)
        await act(async () => current.stop(second))
        expect(current.getState()).toEqual({ status: 'idle' })
        expect(recording.requests[1]!.signal.aborted).toBe(true)
    })

    it.each(['success', 'failure'] as const)('ignores old %s after explicit stop and an identical new target', async (terminal) => {
        let old!: SpeechOperation, next!: SpeechOperation
        await act(async () => {
            old = current.speak('inline:example:1', 'same text', 'en')
            current.stop(old)
            next = current.speak('inline:example:1', 'same text', 'en')
        })
        await act(async () => { if (terminal === 'success') recording.requests[0]!.pending.resolve(); else recording.requests[0]!.pending.reject(new SpeechError('network')) })
        expect(current.getState()).toMatchObject({ status: 'speaking', operation: next })
        await act(async () => recording.requests[1]!.pending.resolve())
        expect(current.getState()).toEqual({ status: 'idle' })
    })

    it.each(['not-allowed', 'unavailable', 'no-voice', 'audio-busy', 'network', 'text-too-long', 'unknown'] as SpeechFailureReason[])('retains only the current safe %s identity until retry or stop', async (reason) => {
        let operation!: SpeechOperation
        await act(async () => { operation = current.speak('inline:example:2', 'hello', 'en') })
        await act(async () => recording.requests[0]!.pending.reject(reason === 'unknown' ? new Error('Bearer sk-private voiceURI') : new SpeechError(reason)))
        expect(current.getState()).toMatchObject({ status: 'failed', operation, reason })
        expect(JSON.stringify(current.state)).not.toContain('sk-private')
        await act(async () => current.stop(operation))
        expect(current.getState()).toEqual({ status: 'idle' })
    })

    it('uses new settings only for the next request and handles a synchronous adapter throw safely', async () => {
        await act(async () => { current.speak('source', 'bonjour', 'fr') })
        settings = { rate: 2, voices: [{ language: 'fr', voiceURI: 'latest' }] }
        await render()
        expect(recording.requests).toHaveLength(1)
        expect(recording.requests[0]!.request).toMatchObject({ rate: 1, voiceURI: 'first' })
        await act(async () => { current.speak('inline:word:2', 'salut', 'fr') })
        expect(recording.requests[1]!.request).toEqual({ text: 'salut', language: 'fr', rate: 2, voiceURI: 'latest' })
        recording.synthesizer.speak = () => { throw new Error('private synchronous failure') }
        await act(async () => { current.speak('result', 'result', 'fr') })
        expect(current.getState()).toMatchObject({ status: 'failed', reason: 'unknown' })
        expect(recording.requests[1]!.signal.aborted).toBe(true)
    })

    it('retires a replaced synthesizer and rejects its retained speak callback without stopping the new reader', async () => {
        const old = recording
        const obsoleteSpeak = current.speak
        await act(async () => { current.speak('source', 'old', 'en') })
        recording = recordingSpeech()
        await render()
        expect(old.requests[0]!.signal.aborted).toBe(true)
        await act(async () => {
            current.speak('result', 'new', 'fr')
            obsoleteSpeak('source', 'obsolete', 'en')
        })
        await act(async () => old.requests[0]!.pending.reject(new SpeechError('not-allowed')))
        expect(old.requests).toHaveLength(1)
        expect(recording.requests).toHaveLength(1)
        expect(recording.requests[0]!.signal.aborted).toBe(false)
        expect(current.state).toMatchObject({ target: 'result', status: 'speaking' })
    })

    it('has symmetric StrictMode activation and aborts the current operation on unmount', async () => {
        await render(true)
        expect(recording.requests).toHaveLength(0)
        await act(async () => { current.speak('inline:word:1', 'word', 'en') })
        await act(async () => root.unmount())
        expect(recording.requests[0]!.signal.aborted).toBe(true)
        await act(async () => { current.speak('result', 'after unmount', 'en') })
        expect(recording.requests).toHaveLength(1)
        root = createRoot(element)
    })
})
