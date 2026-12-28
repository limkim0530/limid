import { useLayoutEffect, useMemo, useRef, useState } from 'react'

export type SettingsMutationKind = 'save' | 'reload' | 'reset' | 'import'
export interface SettingsMutationLease {
    current(): boolean
    release(): void
}
export interface SettingsReadTicket { current(): boolean }

/** UI adoption only: invalidation never withdraws an issued Worker request. */
function createSettingsReadOwner(sourceCurrent: () => boolean, publishMutation: (kind: SettingsMutationKind | undefined) => void) {
    let lifecycle: object | undefined
    let sequence = 0
    let operation: SettingsMutationLease | undefined
    const current = (): boolean => lifecycle !== undefined && sourceCurrent()
    const captureLifecycle = (): SettingsReadTicket => {
        const captured = lifecycle
        return { current: () => current() && lifecycle === captured }
    }
    return {
        current,
        captureLifecycle,
        busy: () => current() && operation !== undefined,
        activate(): () => void {
            const captured = {}
            lifecycle = captured
            sequence += 1
            operation = undefined
            publishMutation(undefined)
            return () => {
                if (lifecycle !== captured) return
                lifecycle = undefined
                sequence += 1
                operation = undefined
            }
        },
        invalidateReads(): void { sequence += 1 },
        beginRead(): SettingsReadTicket {
            const lifetime = captureLifecycle()
            const read = ++sequence
            return { current: () => lifetime.current() && sequence === read }
        },
        beginMutation(kind: SettingsMutationKind): SettingsMutationLease | undefined {
            if (!current() || operation) return undefined
            const lifetime = captureLifecycle()
            sequence += 1
            const lease: SettingsMutationLease = {
                current: () => lifetime.current() && operation === lease,
                release: () => {
                    if (!lease.current()) return
                    operation = undefined
                    publishMutation(undefined)
                },
            }
            operation = lease
            publishMutation(kind)
            return lease
        },
    }
}

/** Actual source identity is visible before cleanup; StrictMode gets a new lifecycle. */
export function useSettingsReadOwner(source: unknown) {
    const sourceRef = useRef(source)
    sourceRef.current = source
    const [mutation, setMutation] = useState<SettingsMutationKind>()
    const owner = useMemo(() => createSettingsReadOwner(() => sourceRef.current === source, setMutation), [source])
    useLayoutEffect(() => owner.activate(), [owner])
    return { owner, mutation: owner.current() ? mutation : undefined }
}
