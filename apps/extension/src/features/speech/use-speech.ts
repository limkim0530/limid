import type { SpeechSettings } from '@limid/contracts'
import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { SpeechError, type SpeechFailureReason, type SpeechSynthesizer } from '../../platform/web-speech/web-speech-synthesizer'

export type SpeechTarget = 'source' | 'result' | `inline:${string}` | `word:${string}`

declare const operationIdentity: unique symbol
/** Memory-only identity; callers can retain it but cannot create an operation. */
export interface SpeechOperation { readonly [operationIdentity]: true }

export interface SpeechViewState {
    status: 'idle' | 'speaking' | 'failed'
    target?: SpeechTarget
    operation?: SpeechOperation
    /** Why reading failed; the UI localizes it. */
    reason?: SpeechFailureReason
}

const DEFAULT_SPEECH: SpeechSettings = { rate: 1, voices: [] }

/** One reading at a time per UI; a new request or `stop` cancels the current one. */
export function useSpeech(synthesizer: SpeechSynthesizer, settings: SpeechSettings | undefined) {
    const [state, setState] = useState<SpeechViewState>({ status: 'idle' })
    const stateRef = useRef(state)
    const source = useRef(synthesizer)
    source.current = synthesizer
    const lifecycle = useRef<{ synthesizer: SpeechSynthesizer } | undefined>(undefined)
    const controller = useRef<{ abort: AbortController; operation: SpeechOperation; lifecycle: object } | undefined>(undefined)
    const settingsRef = useRef(settings)
    settingsRef.current = settings

    const commit = useCallback((next: SpeechViewState): void => { stateRef.current = next; setState(next) }, [])
    const getState = useCallback(() => stateRef.current, [])
    const stop = useCallback((expected?: SpeechOperation) => {
        if (expected !== undefined && stateRef.current.operation !== expected) return
        const previous = controller.current
        controller.current = undefined
        previous?.abort.abort()
        if (stateRef.current.status !== 'idle') commit({ status: 'idle' })
    }, [commit])

    const speak = useCallback((target: SpeechTarget, text: string, language: string | undefined) => {
        const operation = {} as SpeechOperation
        const owner = lifecycle.current
        if (owner?.synthesizer !== synthesizer || source.current !== synthesizer) return operation
        const previous = controller.current
        const next = { abort: new AbortController(), operation, lifecycle: owner }
        controller.current = next
        commit({ status: 'speaking', target, operation })
        previous?.abort.abort()
        const speech = settingsRef.current ?? DEFAULT_SPEECH
        const voiceURI = language ? speech.voices.find((voice) => voice.language === language)?.voiceURI : undefined
        const failed = (reason: unknown): void => {
            if (controller.current !== next || source.current !== synthesizer) return
            commit({ status: 'failed', target, operation, reason: reason instanceof SpeechError ? reason.reason : 'unknown' })
        }
        try { synthesizer.speak({ text, language, rate: speech.rate, voiceURI }, next.abort.signal).then(
            () => {
                if (controller.current !== next || source.current !== synthesizer) return
                controller.current = undefined
                commit({ status: 'idle' })
            },
            failed
        ) } catch (reason) { failed(reason) }
        return operation
    }, [synthesizer, commit])

    useLayoutEffect(() => {
        const current = { synthesizer }
        lifecycle.current = current
        return () => {
            if (lifecycle.current === current) lifecycle.current = undefined
            if (controller.current?.lifecycle === current) stop(controller.current.operation)
        }
    }, [synthesizer, stop])

    return { state, getState, speak, stop, available: synthesizer.available, speaking: state.status === 'speaking' }
}
