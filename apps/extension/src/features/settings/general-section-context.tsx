import { createContext, useContext, useLayoutEffect, useRef } from 'react'
import type { GeneralOperationKey } from './general-groups'

export interface SettingsVisibleScope { current(): boolean }
export interface GeneralOperationReport { complete(phase: 'succeeded' | 'failed'): void }
export interface GeneralSectionScope extends SettingsVisibleScope {
    /** The visible activation, stable across draft and appearance-only renders. */
    readonly identity?: object | undefined
    /** Captures this render's activation, including same-tick departures before hidden commits. */
    canStart(): boolean
    onLeave: (listener: () => void) => () => void
    onAdopt: (listener: () => void) => () => void
    beginOperation(key: GeneralOperationKey): GeneralOperationReport | undefined
}

const standalone: GeneralSectionScope = {
    current: () => true, canStart: () => true,
    onLeave: () => () => undefined, onAdopt: () => () => undefined, beginOperation: () => undefined,
}
export const GeneralSectionContext = createContext<GeneralSectionScope>(standalone)
export const useGeneralSection = (): GeneralSectionScope => useContext(GeneralSectionContext)

/** Confirmation/focus retirement is synchronous; it never cancels the section's issued operation. */
export function useGeneralExit(onLeave: () => void, onAdopt?: () => void): void {
    const scope = useGeneralSection()
    const callbacks = useRef({ onLeave, onAdopt })
    callbacks.current = { onLeave, onAdopt }
    useLayoutEffect(() => {
        const leave = scope.onLeave(() => callbacks.current.onLeave())
        const adopt = scope.onAdopt(() => callbacks.current.onAdopt?.())
        return () => { leave(); adopt() }
    }, [scope.onLeave, scope.onAdopt])
}
