import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SpeechError, type SpeakRequest, type SpeechSynthesizer } from '../../platform/web-speech/web-speech-synthesizer'
import { resolveSpeechLanguage, sourceSpeechLanguage, speechSampleText } from './speech-language'
import { useSpeech } from './use-speech'

let root: Root
let element: HTMLDivElement
let current: ReturnType<typeof useSpeech>
let requests: { request: SpeakRequest; signal: AbortSignal; resolve: () => void; reject: (error: Error) => void }[]

const synthesizer: SpeechSynthesizer = {
    available: true,
    voices: async () => [],
    speak: (request, signal) => new Promise<void>((resolve, reject) => { requests.push({ request, signal, resolve, reject }) }),
    cancel: () => undefined,
}

beforeEach(async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    requests = []
    element = document.createElement('div')
    document.body.append(element)
    root = createRoot(element)
    function Harness() {
        current = useSpeech(synthesizer, { rate: 1.5, voices: [{ language: 'zh-Hans', voiceURI: 'Ting-Ting' }] })
        return <span>{current.state.status}</span>
    }
    await act(async () => { root.render(<Harness />) })
})

afterEach(async () => {
    await act(async () => { root.unmount() })
    element.remove()
})

describe('useSpeech', () => {
    it('passes rate and the preferred voice for the language, then returns to idle', async () => {
        await act(async () => { current.speak('result', '你好', 'zh-Hans') })
        expect(current.state).toMatchObject({ status: 'speaking', target: 'result' })
        expect(requests[0]!.request).toEqual({ text: '你好', language: 'zh-Hans', rate: 1.5, voiceURI: 'Ting-Ting' })
        await act(async () => { requests[0]!.resolve() })
        expect(current.state.status).toBe('idle')
    })

    it('stop aborts the running request and a new request supersedes the old one', async () => {
        await act(async () => { current.speak('source', 'Hello', 'en') })
        await act(async () => { current.stop() })
        expect(requests[0]!.signal.aborted).toBe(true)
        expect(current.state.status).toBe('idle')
        await act(async () => { current.speak('source', 'Hello', undefined) })
        await act(async () => { current.speak('result', 'Again', 'en') })
        expect(requests[1]!.signal.aborted).toBe(true)
        await act(async () => { requests[1]!.resolve() })
        expect(current.state).toMatchObject({ status: 'speaking', target: 'result' })
        expect(requests[2]!.request.voiceURI).toBeUndefined()
    })

    it('surfaces the adapter failure reason, and `unknown` for anything else', async () => {
        await act(async () => { current.speak('result', 'Hello', 'en') })
        await act(async () => { requests[0]!.reject(new SpeechError('no-voice')) })
        expect(current.state).toMatchObject({ status: 'failed', target: 'result', reason: 'no-voice' })
        await act(async () => { current.speak('source', 'Hello', 'en') })
        await act(async () => { requests[1]!.reject(new Error('Bearer sk-secret')) })
        expect(current.state).toMatchObject({ status: 'failed', target: 'source', reason: 'unknown' })
    })
})

describe('speech language helpers', () => {
    it('uses the explicit language and guesses only for auto', () => {
        expect(resolveSpeechLanguage('fr', '你好')).toBe('fr')
        expect(resolveSpeechLanguage('auto', '你好世界')).toBe('zh-Hans')
        expect(resolveSpeechLanguage(undefined, 'Hello')).toBe('en')
        expect(resolveSpeechLanguage('auto', '123')).toBeUndefined()
    })

    it('reads a word from a result in the result language and leaves other sources unchanged', () => {
        expect(sourceSpeechLanguage('auto', { targetLanguage: 'zh-Hans', sourceLanguage: 'de', sourceKind: 'context' }, 'Gift')).toBe('de')
        expect(sourceSpeechLanguage('auto', { targetLanguage: 'zh-Hans', sourceLanguage: 'fr', sourceKind: 'detected' }, 'bonjour')).toBe('en')
        expect(sourceSpeechLanguage('fr', undefined, 'bonjour')).toBe('fr')
    })

    it('has a sample for common languages and falls back to English', () => {
        expect(speechSampleText('zh-Hans')).toContain('Limid')
        expect(speechSampleText('pt-BR')).toBe(speechSampleText('pt'))
        expect(speechSampleText('eo')).toBe(speechSampleText('en'))
    })
})
