import type { NewVocabularyEntry, VocabularyItemV1 } from '@limid/contracts'
import { isCollectableTerm } from '@limid/core/vocabulary'
import { useCallback, useEffect, useRef, useState } from 'react'

/** The three operations both vocabulary clients provide. */
export interface CollectClient {
    collect(entry: NewVocabularyEntry): Promise<{ item: VocabularyItemV1; created: boolean }>
    lookup(term: string, sourceLanguage: string): Promise<VocabularyItemV1 | undefined>
    forget(id: string): Promise<void>
    subscribe?(listener: () => void): () => void
}

export interface CollectState {
    /** `unknown` until the lookup answered; `unavailable` when the text is not a term or there is no result yet. */
    status: 'unavailable' | 'unknown' | 'saved' | 'unsaved' | 'busy'
    item?: VocabularyItemV1
    /** The raw failure of the last toggle; the UI localizes it. */
    error?: unknown
}

export interface UseCollectOptions {
    /** The source text; the button only appears for collectable terms. */
    term: string
    /** Description to store; empty until the translation completed. */
    description: string
    /** False while translating, on errors, or when there is nothing to save yet. */
    ready: boolean
    /** The language the result was shown with; the worker settles `auto`. */
    sourceLanguage: string
    targetLanguage: string
    /** A new workbench task may use the same word and result text. */
    taskVersion?: number
}

/**
 * "Save word" button state: looks the term up when a result is ready, toggles
 * between collect and forget, and re-checks when the worker reports a
 * vocabulary change from another surface.
 *
 * The worker bumps the revision before it answers a collect, so a change
 * notification can arrive while a toggle is in flight; it is queued and
 * replayed after the toggle settles instead of racing its state update.
 */
export function useCollect(client: CollectClient, options: UseCollectOptions) {
    const { term, description, ready, sourceLanguage, targetLanguage, taskVersion } = options
    const collectable = ready && isCollectableTerm(term) && description.trim().length > 0
    const [state, setState] = useState<CollectState>({ status: 'unavailable' })
    const stateRef = useRef(state)
    stateRef.current = state
    const generation = useRef(0)
    const busy = useRef(false)
    const recheck = useRef(false)

    const reset = useCallback((): void => {
        generation.current += 1
        busy.current = false
        recheck.current = false
        stateRef.current = { status: 'unavailable' }
        setState(stateRef.current)
    }, [])

    const check = useCallback((): void => {
        if (busy.current) {
            recheck.current = true
            return
        }
        const token = ++generation.current
        if (!collectable) {
            setState({ status: 'unavailable' })
            return
        }
        setState((previous) => (previous.status === 'saved' || previous.status === 'unsaved' ? previous : { status: 'unknown' }))
        client.lookup(term, sourceLanguage).then((item) => {
            if (token !== generation.current) return
            setState(item ? { status: 'saved', item } : { status: 'unsaved' })
        }).catch(() => {
            if (token !== generation.current) return
            setState({ status: 'unsaved' })
        })
    }, [client, term, collectable, description, sourceLanguage, targetLanguage, taskVersion])

    useEffect(() => {
        reset()
        check()
        const unsubscribe = client.subscribe?.(check)
        return () => {
            unsubscribe?.()
            generation.current += 1
        }
    }, [client, check, reset])

    const toggle = useCallback(async (): Promise<void> => {
        if (busy.current || !collectable) return
        const current = stateRef.current
        if (current.status === 'unknown' || current.status === 'busy') return
        busy.current = true
        const token = ++generation.current
        setState({ status: 'busy', ...(current.item ? { item: current.item } : {}) })
        try {
            if (current.status === 'saved' && current.item) {
                await client.forget(current.item.id)
                if (token !== generation.current) return
                setState({ status: 'unsaved' })
            } else {
                const { item } = await client.collect({ term, description, sourceLanguage, targetLanguage })
                if (token !== generation.current) return
                setState({ status: 'saved', item })
            }
        } catch (reason) {
            if (token === generation.current) setState({ ...current, error: reason ?? new Error('The word could not be saved.') })
        } finally {
            if (token === generation.current) {
                busy.current = false
                if (recheck.current) {
                    recheck.current = false
                    check()
                }
            }
        }
    }, [client, collectable, term, description, sourceLanguage, targetLanguage, check])

    return { state, collectable, toggle, reset }
}
