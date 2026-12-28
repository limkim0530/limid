import type { SpeechSettings } from '@limid/contracts'
import { act, startTransition, StrictMode, Suspense, use } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LocaleProvider } from '../../i18n/react'
import { SpeechError } from '../../platform/web-speech/web-speech-synthesizer'
import { inlineDictionary, inlineExamples } from '../../test-utils/inline-speech'
import { deferred, recordingSpeech } from '../../test-utils/speech'
import { ResultView } from '../translation/ResultView'
import { lexMarkdown } from '../markdown/lex-markdown'
import { createMarkdownView } from '../markdown/MarkdownView'
import type { TranslationViewState } from '../translation/use-translation'
import { useInlineResultSpeech } from './use-inline-result-speech'
import { useSpeech } from './use-speech'

const MarkdownView = createMarkdownView({ lex: lexMarkdown })

let root: Root, element: HTMLDivElement, recording: ReturnType<typeof recordingSpeech>, reader: ReturnType<typeof useSpeech>, current: ReturnType<typeof useInlineResultSpeech>
let live: TranslationViewState, state: TranslationViewState, source: object, token: number, owner: { current(): boolean }, blocked: boolean, markdown: boolean, locale: 'en' | 'zh-CN', settings: SpeechSettings
let suspended: ReturnType<typeof deferred<undefined>> | undefined
const onStart = vi.fn()
const getState = () => live
const ownerFor = (captured: number) => ({ current: () => captured === token && !blocked })
function Harness() {
    reader = useSpeech(recording.synthesizer, settings)
    current = useInlineResultSpeech({ reader, result: state, getState, source, owner, disabled: blocked, onStart })
    return <LocaleProvider locale={locale}><ResultView text={state.text} status={state.status} markdown={markdown} renderer={MarkdownView} controls={current.controls} />{current.failureReason ? <p role="status">{current.failureReason}</p> : null}</LocaleProvider>
}
function Delivery() { if (suspended) use(suspended.promise); return null }
const tree = (strict = false) => { const content = <Suspense fallback="Pending"><Harness /><Delivery /></Suspense>; return strict ? <StrictMode>{content}</StrictMode> : content }
const render = async (strict = false) => { await act(async () => root.render(tree(strict))) }
const click = async (index = 0) => { await act(async () => element.querySelectorAll<HTMLButtonElement>('button')[index]!.click()) }
beforeEach(async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    recording = recordingSpeech(); source = {}; token = 1; blocked = false; owner = ownerFor(token); markdown = false; locale = 'en'; suspended = undefined
    settings = { rate: 1, voices: [{ language: 'fr', voiceURI: 'French' }] }
    live = state = { status: 'completed', text: inlineDictionary(), outputRenderingFormat: 'inherit', input: { text: 'original source', sourceLanguage: 'fr', targetLanguage: 'ja' } }
    onStart.mockClear()
    element = document.createElement('div'); document.body.append(element); root = createRoot(element)
    await render()
})
afterEach(async () => { await act(async () => root.unmount()); element.remove() })

describe('result-owned inline speech', () => {
    it('reads the explicit word and full original sentence in the result source language, ignoring IPA language labels', async () => {
        expect(recording.requests).toHaveLength(0)
        await click(); await click(1)
        expect(recording.requests.map(item => item.request)).toEqual([
            { text: 'run', language: 'fr', rate: 1, voiceURI: 'French' },
            { text: 'I run (with friends).', language: 'fr', rate: 1, voiceURI: 'French' },
        ])
        expect(recording.requests[0]!.signal.aborted).toBe(true)
        expect(onStart).toHaveBeenCalledTimes(2)
    })

    it('uses target for Examples-only and the latest click settings, without restarting for display changes', async () => {
        live = state = { ...live, text: inlineExamples }
        await render(); await click()
        expect(recording.requests[0]!.request).toMatchObject({ text: 'Bonjour (mon ami).', language: 'ja', rate: 1 })
        const operation = reader.getState().operation
        settings = { rate: 2, voices: [{ language: 'ja', voiceURI: 'Japanese' }] }
        locale = 'zh-CN'; markdown = true
        await render()
        expect(reader.getState().operation).toBe(operation)
        expect(recording.requests).toHaveLength(1)
        await click(1)
        expect(recording.requests[1]!.request).toEqual({ text: 'Encore une phrase.', language: 'ja', rate: 2, voiceURI: 'Japanese' })
    })

    it('uses the existing auto script fallback', async () => {
        live = state = { ...live, input: { ...live.input!, sourceLanguage: 'auto' } }
        await render(); await click()
        expect(recording.requests[0]!.request.language).toBe('en')
    })

    it('handles same-tick same-button stop and another button taking over using synchronous state', async () => {
        const controls = current.controls!
        await act(async () => { controls.onToggle(controls.document.anchors[1]!); controls.onToggle(controls.document.anchors[1]!) })
        expect(recording.requests).toHaveLength(1)
        expect(recording.requests[0]!.signal.aborted).toBe(true)
        expect(reader.getState()).toEqual({ status: 'idle' })
        await act(async () => { controls.onToggle(controls.document.anchors[2]!); controls.onToggle(controls.document.anchors[3]!) })
        expect(recording.requests).toHaveLength(3)
        expect(recording.requests[1]!.signal.aborted).toBe(true)
        expect(recording.requests[2]!.signal.aborted).toBe(false)
        expect(element.querySelectorAll('[aria-pressed="true"]')).toHaveLength(1)
    })

    it('preserves a new full-source operation when the previous result owner is retired', async () => {
        const old = current.controls!
        await click()
        await act(async () => {
            reader.speak('source', 'new original', 'en')
            token += 1
            owner = ownerFor(token)
            live = state = { ...live, input: { ...live.input! } }
            root.render(tree())
            old.onToggle(old.document.anchors[1]!)
        })
        expect(recording.requests).toHaveLength(2)
        expect(recording.requests[1]!.signal.aborted).toBe(false)
        await act(async () => recording.requests[0]!.pending.reject(new Error('private old failure')))
        expect(reader.getState()).toMatchObject({ target: 'source', status: 'speaking' })
        expect(current.failureReason).toBeUndefined()
    })

    it.each(['input', 'text', 'token', 'busy', 'truncated', 'owner', 'preparing'] as const)('rejects an obsolete click after synchronous %s change before React renders', async (change) => {
        const controls = current.controls!
        await act(async () => {
            if (change === 'input') live = { ...live, input: { ...live.input! } }
            if (change === 'text') live = { ...live, text: live.text + 'Changed.' }
            if (change === 'token') token += 1
            if (change === 'busy') live = { ...live, status: 'connecting' }
            if (change === 'truncated') live = { ...live, truncated: true }
            if (change === 'owner' || change === 'preparing') blocked = true
            controls.onToggle(controls.document.anchors[0]!)
        })
        expect(recording.requests).toHaveLength(0)
        expect(onStart).not.toHaveBeenCalled()
        expect(reader.getState()).toEqual({ status: 'idle' })
    })

    it('requires anchor object membership instead of accepting matching forged values', async () => {
        const controls = current.controls!
        await act(async () => controls.onToggle({ ...controls.document.anchors[0]! }))
        expect(recording.requests).toHaveLength(0)
    })

    it.each(['source', 'speech'] as const)('rejects retained controls after %s render while commit and cleanup are suspended', async (change) => {
        const old = current.controls!
        const first = recording
        source = {}
        if (change === 'speech') recording = recordingSpeech()
        suspended = deferred<undefined>()
        await act(async () => startTransition(() => root.render(tree())))
        await act(async () => old.onToggle(old.document.anchors[0]!))
        expect(first.requests).toHaveLength(0)
        expect(recording.requests).toHaveLength(0)
        const pending = suspended; suspended = undefined
        await act(async () => pending.resolve(undefined))
        await click()
        expect(recording.requests).toHaveLength(1)
    })

    it('retires only the failed mapping snapshot, ignoring its report after a new task starts', async () => {
        const old = current.controls!
        await click()
        await act(async () => old.onUnavailable?.())
        expect(recording.requests[0]!.signal.aborted).toBe(true)
        token += 1; owner = ownerFor(token); live = state = { ...live, input: { ...live.input! } }
        await render(); await click(1)
        await act(async () => old.onUnavailable?.())
        expect(recording.requests[1]!.signal.aborted).toBe(false)
    })

    it('shows only current safe failures, allows explicit retry, and clears success without extra speech', async () => {
        await click(1)
        await act(async () => recording.requests[0]!.pending.reject(new SpeechError('no-voice')))
        expect(current.failureReason).toBe('no-voice')
        expect(element.querySelector('[role="status"]')?.textContent).toBe('no-voice')
        await click(1)
        expect(current.failureReason).toBeUndefined()
        await act(async () => recording.requests[1]!.pending.resolve())
        expect(reader.getState()).toEqual({ status: 'idle' })
        expect(element.querySelector('[aria-pressed="true"]')).toBeNull()
        expect(recording.requests).toHaveLength(2)
    })

    it('activates symmetrically under StrictMode and pagehide leaves stale controls unable to start', async () => {
        await render(true)
        const controls = current.controls!
        expect(recording.requests).toHaveLength(0)
        await click()
        await act(async () => window.dispatchEvent(new Event('pagehide')))
        expect(recording.requests[0]!.signal.aborted).toBe(true)
        await act(async () => controls.onToggle(controls.document.anchors[0]!))
        expect(recording.requests).toHaveLength(1)
    })

    it.each(['failed', 'cancelled', 'streaming', 'idle'] as const)('does not expose controls for %s result fragments', async (status) => {
        live = state = { ...live, status }
        await render()
        expect(current.controls).toBeUndefined()
        expect(element.querySelector('button')).toBeNull()
    })
})
