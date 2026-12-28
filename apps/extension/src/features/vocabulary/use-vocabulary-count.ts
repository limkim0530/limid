import { useCallback, useEffect, useRef, useState } from 'react'
import type { VocabularyClient } from '../../platform/chrome/runtime/vocabulary-client'

export interface VocabularyCountState {
    count?: number
    loading: boolean
    writing: boolean
    error?: unknown
    operationError?: unknown
}

/** Options count/clear owner. Notifications and page recovery only read; a write always refreshes its own result. */
export function useVocabularyCount(client: VocabularyClient) {
    const [state, setState] = useState<VocabularyCountState>({ loading: true, writing: false })
    const stateRef = useRef(state)
    const generation = useRef(0)
    const lifecycle = useRef(0)
    const active = useRef(false)
    const writing = useRef(false)
    const clientRef = useRef(client)
    clientRef.current = client
    const owns = useCallback(() => active.current && clientRef.current === client, [client])
    const publish = useCallback((next: VocabularyCountState) => { stateRef.current = next; setState(next) }, [])
    const reload = useCallback(async (): Promise<void> => {
        if (!owns()) return
        const token = ++generation.current
        const owner = lifecycle.current
        const { error: _error, ...previous } = stateRef.current
        publish({ ...previous, loading: true })
        if (writing.current) return
        const current = () => owns() && owner === lifecycle.current && token === generation.current
        try {
            const count = await client.count()
            if (current()) publish({ ...stateRef.current, count, loading: false })
        } catch (reason) {
            if (current()) {
                const { count: _count, ...view } = stateRef.current
                publish({ ...view, loading: false, error: reason ?? new Error('Could not count the vocabulary.') })
            }
        }
    }, [client, owns, publish])

    useEffect(() => {
        active.current = true
        const owner = ++lifecycle.current
        writing.current = false
        publish({ loading: true, writing: false })
        void reload()
        const stop = client.subscribe(() => { void reload() })
        const focus = () => { void reload() }
        const visible = () => { if (document.visibilityState === 'visible') void reload() }
        window.addEventListener('focus', focus)
        document.addEventListener('visibilitychange', visible)
        return () => {
            stop()
            window.removeEventListener('focus', focus)
            document.removeEventListener('visibilitychange', visible)
            if (lifecycle.current === owner) {
                active.current = false
                lifecycle.current += 1
                generation.current += 1
                writing.current = false
            }
        }
    }, [client, owns, publish, reload])

    const clear = useCallback(async (): Promise<boolean> => {
        const view = stateRef.current
        if (!owns() || writing.current || view.loading || view.error !== undefined || !view.count) return false
        const owner = lifecycle.current
        writing.current = true
        generation.current += 1
        const { operationError: _error, ...previous } = view
        publish({ ...previous, loading: true, writing: true })
        const current = () => owns() && owner === lifecycle.current
        let succeeded = false
        try {
            await client.clear()
            succeeded = true
        } catch (reason) {
            if (current()) publish({ ...stateRef.current, operationError: reason ?? new Error('Could not clear the vocabulary.') })
        } finally {
            if (current()) {
                writing.current = false
                publish({ ...stateRef.current, writing: false })
                await reload()
            }
        }
        return succeeded && current()
    }, [client, owns, publish, reload])

    return { state, reload, clear }
}
