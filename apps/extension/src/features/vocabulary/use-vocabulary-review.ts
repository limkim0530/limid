import type { VocabularyItemV1 } from '@limid/contracts'
import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import type { VocabularyClient } from '../../platform/chrome/runtime/vocabulary-client'

export type ReviewState =
    | { phase: 'loading' }
    | { phase: 'failed'; error: unknown }
    | { phase: 'round'; items: VocabularyItemV1[]; index: number; reviewed: number; revealed: boolean; save: 'idle' | 'saving' | 'saved' | 'missing' | 'failed'; error?: unknown }
    | { phase: 'complete'; total: number; reviewed: number }

/** A round keeps its sampled order even when review writes refresh the vocabulary list. */
export function useVocabularyReview(client: Pick<VocabularyClient, 'sample' | 'review'>) {
    const [state, setState] = useState<ReviewState>({ phase: 'loading' })
    const stateRef = useRef(state)
    const clientRef = useRef(client)
    clientRef.current = client
    const generation = useRef(0)
    const active = useRef(false)
    const owns = useCallback(() => active.current && clientRef.current === client, [client])
    const publish = useCallback((next: ReviewState): void => {
        stateRef.current = next
        setState(next)
    }, [])

    const read = useCallback(async (): Promise<void> => {
        const token = ++generation.current
        publish({ phase: 'loading' })
        const current = () => owns() && token === generation.current
        try {
            const items = await client.sample()
            if (!current()) return
            publish(items.length
                ? { phase: 'round', items, index: 0, reviewed: 0, revealed: false, save: 'idle' }
                : { phase: 'complete', total: 0, reviewed: 0 })
        } catch (error) {
            if (current()) publish({ phase: 'failed', error })
        }
    }, [client, owns, publish])

    useLayoutEffect(() => {
        active.current = true
        void read()
        return () => { active.current = false; generation.current += 1 }
    }, [read])

    const current = (): boolean => owns() && stateRef.current === state
    const start = (): void => { if (current() && state.phase !== 'loading') void read() }
    const end = (): boolean => {
        if (!owns()) return false
        active.current = false
        generation.current += 1
        return true
    }
    const reveal = async (): Promise<void> => {
        if (!current() || state.phase !== 'round' || state.revealed && state.save !== 'failed') return
        const item = state.items[state.index]
        if (!item) return
        const token = generation.current
        publish({ ...state, revealed: true, save: 'saving', error: undefined })
        try {
            const updated = await client.review(item.id)
            if (!owns() || token !== generation.current) return
            publish({
                ...state, revealed: true, save: updated ? 'saved' : 'missing',
                reviewed: state.reviewed + (updated ? 1 : 0),
                items: updated ? state.items.map((entry, index) => index === state.index ? updated : entry) : state.items,
            })
        } catch (error) {
            if (owns() && token === generation.current) publish({ ...state, revealed: true, save: 'failed', error })
        }
    }

    const next = (): boolean => {
        if (!current() || state.phase !== 'round' || state.save === 'saving') return false
        publish(state.index + 1 === state.items.length
            ? { phase: 'complete', total: state.items.length, reviewed: state.reviewed }
            : { ...state, index: state.index + 1, revealed: false, save: 'idle', error: undefined })
        return true
    }

    return { state, current, start, end, reveal, next }
}
