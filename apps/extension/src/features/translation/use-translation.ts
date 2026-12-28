import type { HistoryWarning, OutputRenderingFormat, PublicError, TokenUsage, TranslationLanguage, TranslationResolution, TranslationStartMessageV1, WorkbenchSnapshot } from '@limid/contracts'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { TranslationPortClient, TranslationStreamHandle } from '../../platform/chrome/runtime/translation-port-client'

export interface TranslationViewState {
    status: 'idle' | 'connecting' | 'streaming' | 'completed' | 'cancelled' | 'failed'
    text: string
    outputRenderingFormat: OutputRenderingFormat
    input?: TranslationStartMessageV1['payload']
    error?: PublicError
    resolution?: TranslationResolution
    /** Small result metadata survives window snapshots without the full compilation report. */
    language?: TranslationLanguage
    usage?: TokenUsage
    /** Set when the worker stored the completed translation in history. */
    historyId?: string
    /** Current task only; retained by in-memory navigation but excluded from window snapshots. */
    historyWarning?: HistoryWarning
    /** Known truncation of this result. Missing means unknown. */
    truncated?: boolean
}

export type RestorableTranslationState = Omit<TranslationViewState, 'status'> & {
    status: 'idle' | 'completed' | 'cancelled' | 'failed'
}

/** Shared request lifecycle; selection geometry and workspace persistence live in their own features. */
export function useTranslation(client: TranslationPortClient, initial?: RestorableTranslationState) {
    const [state, setState] = useState<TranslationViewState>(() => initial ? structuredClone(initial) : { status: 'idle', text: '', outputRenderingFormat: 'inherit' })
    const stateRef = useRef(state)
    const commit = useCallback((next: TranslationViewState): void => {
        stateRef.current = next
        setState(next)
    }, [])
    // Task switches must capture deltas received before React's next render.
    const getState = useCallback(() => stateRef.current, [])
    const generation = useRef(0)
    const busy = useRef(false)
    const handle = useRef<TranslationStreamHandle | undefined>(undefined)

    const cancel = useCallback(() => {
        if (!busy.current) return
        generation.current += 1
        busy.current = false
        handle.current?.cancel()
        handle.current = undefined
        commit({ ...stateRef.current, status: 'cancelled' })
    }, [commit])

    const start = useCallback((payload: TranslationStartMessageV1['payload'], forceRefresh = false) => {
        if (busy.current) return
        const token = ++generation.current
        busy.current = true
        const captured = {
            text: payload.text, sourceLanguage: payload.sourceLanguage, targetLanguage: payload.targetLanguage,
            ...(payload.targetLanguage === 'auto' && payload.autoTargets ? { autoTargets: { ...payload.autoTargets } } : {}),
            ...(payload.lookupSourceLanguage === undefined ? {} : { lookupSourceLanguage: payload.lookupSourceLanguage }),
            ...(payload.providerId === undefined ? {} : { providerId: payload.providerId }),
            ...(payload.modelId === undefined ? {} : { modelId: payload.modelId }),
            ...(payload.actionId === undefined ? {} : { actionId: payload.actionId }),
            ...(payload.contextualLookup === undefined ? {} : { contextualLookup: { start: payload.contextualLookup.start, end: payload.contextualLookup.end } }),
            ...(payload.wordLookup === 'details' ? { wordLookup: 'details' as const } : {}),
        }
        commit({ status: 'connecting', text: '', outputRenderingFormat: 'inherit', input: { ...captured, ...(captured.contextualLookup ? { contextualLookup: { ...captured.contextualLookup } } : {}) } })
        const update = (change: (previous: TranslationViewState) => TranslationViewState, terminal = false): void => {
            if (token !== generation.current || !busy.current) return
            if (terminal) busy.current = false
            commit(change(stateRef.current))
        }
        try {
            handle.current = client.start(forceRefresh ? { ...captured, forceRefresh: true } : captured, {
                onStarted: () => update((previous) => ({ ...previous, status: 'streaming' })),
                onResolved: (resolution) => update((previous) => ({ ...previous, resolution: structuredClone(resolution), language: { ...resolution.language }, outputRenderingFormat: resolution.outputRenderingFormat })),
                onDelta: (text) => update((previous) => ({ ...previous, status: 'streaming', text: previous.text + text })),
                onCompleted: ({ text, usage, historyId, historyWarning, truncated }) => update((previous) => ({ ...previous, status: 'completed', text, ...(usage ? { usage } : {}), ...(historyId ? { historyId } : historyWarning ? { historyWarning } : {}), truncated: truncated === true }), true),
                onFailed: (error) => update((previous) => ({ ...previous, status: 'failed', error }), true),
                onCancelled: () => update((previous) => ({ ...previous, status: 'cancelled' }), true),
            })
        } catch {
            update((previous) => ({ ...previous, status: 'failed', error: {
                code: 'STREAM_INTERRUPTED', message: 'Could not connect to the extension. Please try again.', retryable: true,
            } }), true)
        }
    }, [client, commit])

    const restore = useCallback((snapshot: RestorableTranslationState | Pick<WorkbenchSnapshot, 'result' | 'status' | 'resultTruncated' | 'outputRenderingFormat' | 'language'>) => {
        cancel()
        generation.current += 1
        commit('result' in snapshot
            ? { status: snapshot.status, text: snapshot.result, outputRenderingFormat: snapshot.outputRenderingFormat, ...(snapshot.resultTruncated === undefined ? {} : { truncated: snapshot.resultTruncated }), ...(snapshot.language ? { language: { ...snapshot.language } } : {}) }
            : structuredClone(snapshot))
    }, [cancel, commit])

    /** With `input`, the refused request stays known, so handing the task over keeps its provider and model. */
    const fail = useCallback((error: PublicError, input?: TranslationStartMessageV1['payload']) => {
        cancel()
        commit({ status: 'failed', text: '', outputRenderingFormat: 'inherit', error, ...(input ? { input } : {}) })
    }, [cancel, commit])

    useEffect(() => () => {
        generation.current += 1
        busy.current = false
        handle.current?.cancel()
        client.dispose()
    }, [client])

    return { state, getState, start, cancel, restore, fail, busy: state.status === 'connecting' || state.status === 'streaming' }
}
