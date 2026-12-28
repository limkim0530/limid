import type { SyncState } from '@limid/contracts/sync'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { SyncClient } from '../../../platform/chrome/runtime/sync-client'
import type { GeneralSectionScope } from '../../settings/general-section-context'

export type SyncOperation = 'connect' | 'run' | 'blocks' | 'disconnect'

export interface SyncControl {
    /** Undefined until the worker has answered. */
    state: SyncState | undefined
    operation: SyncOperation | undefined
    /** Of the last operation, or of reading the state. */
    failure: unknown
    /** A sync finished on this page, so its counts are news. */
    finished: boolean
    /** `settled` runs in the update that ends the operation, so what it changes appears together with the result. */
    perform: (operation: SyncOperation, request: (client: SyncClient) => Promise<SyncState>, settled: (succeeded: boolean) => void) => Promise<void>
}

export function useSync(client: SyncClient, scope: GeneralSectionScope): SyncControl {
    const [state, setState] = useState<SyncState>()
    const [operation, setOperation] = useState<SyncOperation>()
    const [failure, setFailure] = useState<unknown>()
    const [finished, setFinished] = useState(false)
    const busy = useRef(false)
    const lifetime = useRef<object | undefined>(undefined)

    useEffect(() => {
        const current = {}
        lifetime.current = current
        let request = 0
        const load = (): void => {
            // The answer of an operation of this page follows by itself.
            if (busy.current) return
            const ticket = ++request
            const relevant = (): boolean => lifetime.current === current && ticket === request && !busy.current
            void client.status().then((next) => { if (relevant()) { setState(next); setFailure(undefined) } }, (reason: unknown) => { if (relevant()) setFailure(reason) })
        }
        load()
        const stop = client.subscribe(load)
        // A sync of another page that saved nothing leaves no trace to observe.
        window.addEventListener('focus', load)
        return () => {
            lifetime.current = undefined
            busy.current = false
            stop()
            window.removeEventListener('focus', load)
            setOperation(undefined)
        }
    }, [client])

    const perform = useCallback<SyncControl['perform']>(async (kind, request, settled) => {
        const current = lifetime.current
        if (!current || busy.current || !scope.canStart()) return
        busy.current = true
        setOperation(kind)
        setFailure(undefined)
        setFinished(false)
        let succeeded = false
        const report = kind === 'connect' || kind === 'run' ? scope.beginOperation('data-sync') : undefined
        try {
            const next = await request(client)
            const complete = next.error === undefined && Object.values(next.results).every((result) => result?.status === 'done')
            report?.complete(complete ? 'succeeded' : 'failed')
            if (lifetime.current !== current) return
            setState(next)
            setFinished(kind === 'connect' || kind === 'run')
            succeeded = true
        } catch (reason) {
            report?.complete('failed')
            if (lifetime.current === current) setFailure(reason ?? new Error('sync failed'))
        } finally {
            if (lifetime.current === current) {
                busy.current = false
                setOperation(undefined)
                settled(succeeded)
            }
        }
    }, [client, scope])

    return { state, operation, failure, finished, perform }
}
