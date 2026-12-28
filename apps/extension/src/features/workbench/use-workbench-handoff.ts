import type { Handoff, WorkbenchSession, WorkbenchSnapshot } from '@limid/contracts'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { WorkbenchClient } from '../../platform/chrome/runtime/workbench-client'
import { sameTask } from './navigation'

interface Lifecycle { current(): boolean }
interface Operation {
    pending: Handoff
    windowId: number
    sequence: number
    task: number
    lifecycle: Lifecycle
}
export interface HandoffFailure { operation: Operation; reason: unknown; uncertain: boolean }
interface Options {
    client: WorkbenchClient
    owner: Lifecycle & { captureLifecycle(): Lifecycle }
    ready: boolean
    getWindow(): number | undefined
    getPending(): Handoff | undefined
    getSequence(): number
    updatePending(pending: Handoff | undefined): void
    getToken(): number
    isCurrent(token: number): boolean
    pauseSaving(): void
    resumeSaving(): void
    beforeReceive(): void
    acceptSnapshot(snapshot: WorkbenchSnapshot): void
}

function sameSnapshot(a: WorkbenchSnapshot, b: WorkbenchSnapshot): boolean {
    return sameTask(a, b) && a.result === b.result && a.status === b.status && a.outputRenderingFormat === b.outputRenderingFormat
        && a.resultTruncated === b.resultTruncated && a.language?.targetLanguage === b.language?.targetLanguage
        && a.language?.sourceLanguage === b.language?.sourceLanguage && a.language?.sourceKind === b.language?.sourceKind
        && a.language?.reason === b.language?.reason
}

/** Consumption is the commit boundary. A lost reply is reconciled by one authoritative session read. */
export function useWorkbenchHandoff(options: Options) {
    const latest = useRef(options)
    latest.current = options
    const active = useRef<Operation | undefined>(undefined)
    const attempts = useRef(new Set<string>())
    const takingRef = useRef(false)
    const [taking, setTaking] = useState(false)
    const [failure, setFailure] = useState<HandoffFailure>()
    const failureRef = useRef<HandoffFailure | undefined>(undefined)
    const { client, owner } = options
    const currentWindow = options.getWindow()
    useLayoutEffect(() => {
        active.current = undefined
        attempts.current.clear()
        takingRef.current = false
        failureRef.current = undefined
        setTaking(false)
        setFailure(undefined)
        return () => { active.current = undefined; takingRef.current = false }
    }, [client, owner, currentWindow])

    const run = useCallback(async (pending: Handoff, retry?: HandoffFailure, retryToken?: number): Promise<void> => {
        const current = latest.current
        const windowId = current.getWindow()
        if (current.client !== client || current.owner !== owner || !owner.current() || !current.ready || takingRef.current || windowId === undefined) return
        if (retry && (failureRef.current !== retry || !retry.operation.lifecycle.current() || retry.operation.windowId !== windowId
            || retryToken === undefined || !current.isCurrent(retryToken))) return
        if (!retry && (current.getPending()?.id !== pending.id || attempts.current.has(pending.id))) return
        const operation: Operation = { pending: structuredClone(pending), windowId, sequence: current.getSequence(), task: current.getToken(), lifecycle: owner.captureLifecycle() }
        const owns = (): boolean => active.current === operation && operation.lifecycle.current() && latest.current.client === client
            && latest.current.owner === owner && latest.current.getWindow() === windowId
        const canApply = (): boolean => owns() && latest.current.isCurrent(operation.task)
        active.current = operation
        attempts.current.add(pending.id)
        takingRef.current = true
        setTaking(true)
        failureRef.current = undefined
        setFailure(undefined)
        current.pauseSaving()
        current.beforeReceive()
        let uncertain = false
        let readingForRetry = retry !== undefined
        const failed = (reason: unknown, unknownCommit = false): void => {
            if (!owns()) return
            uncertain = unknownCommit
            const next = { operation, reason, uncertain }
            failureRef.current = next
            setFailure(next)
        }
        const apply = (session: WorkbenchSession, consumed: boolean): boolean => {
            if (!owns()) return false
            const live = latest.current
            const newer = live.getSequence() !== operation.sequence && live.getPending() !== undefined && live.getPending()?.id !== pending.id
            if (newer) return false
            if (!canApply()) {
                failed(new Error('The task changed while receiving the handoff.'), consumed)
                return false
            }
            if (live.getSequence() === operation.sequence || live.getPending()?.id === pending.id) live.updatePending(session.pending)
            if (session.pending && session.pending.id !== pending.id) return false
            if (consumed && session.draft) { live.acceptSnapshot(session.draft); return true }
            return false
        }
        const recover = async (reason: unknown): Promise<void> => {
            if (!owns()) return
            try {
                const saved = await client.session(windowId)
                if (!owns()) return
                const consumed = saved.pending?.id !== pending.id && saved.draft !== undefined && sameSnapshot(saved.draft, operation.pending.snapshot)
                if (!apply(saved, consumed) && saved.pending?.id === pending.id) failed(reason)
                else if (!consumed && !saved.pending) failed(reason)
            } catch { failed(reason, true) }
        }
        try {
            if (retry) {
                // Never consume twice when the first call committed but its response was lost.
                const saved = await client.session(windowId)
                if (!canApply()) return
                if (saved.pending?.id !== pending.id) {
                    const consumed = !!saved.draft && sameSnapshot(saved.draft, operation.pending.snapshot)
                    if (!apply(saved, consumed) && !saved.pending) failed(retry.reason)
                    return
                }
                const live = latest.current.getPending()
                if (live && live.id !== pending.id) return
                readingForRetry = false
            }
            // The real client drains already-issued saves before consuming this exact ID.
            const response = await client.consume(windowId, pending.id)
            apply(response.payload, response.consumed === true)
        } catch (reason) {
            if (!owns()) return
            if (readingForRetry) {
                // A retry's first read can itself fail; one more read is unnecessary.
                failed(reason, true)
            } else await recover(reason)
        } finally {
            if (owns()) {
                active.current = undefined
                takingRef.current = false
                setTaking(false)
                if (!uncertain) latest.current.resumeSaving()
            }
        }
    }, [client, owner])

    const pending = options.getPending()
    useEffect(() => {
        if (options.ready && !taking && pending && !attempts.current.has(pending.id)) void run(pending)
    }, [options.ready, pending, taking, run])

    const visibleFailure = failure && failure.operation.lifecycle.current()
        && failure.operation.windowId === options.getWindow() ? failure : undefined
    const retryToken = options.getToken()
    return { taking, takingRef, failure: visibleFailure, retry: () => {
        if (visibleFailure && latest.current.isCurrent(retryToken)) void run(visibleFailure.operation.pending, visibleFailure, retryToken)
    } }
}
