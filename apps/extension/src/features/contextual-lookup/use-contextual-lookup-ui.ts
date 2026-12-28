import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import type { ContextualLookupUiContext, ContextualLookupUiHandle, ContextualLookupUiOptions } from './contextual-lookup-ui-api'
import { loadContextualLookupUi } from './load-contextual-lookup-ui'

/** Only this bridge is initial code. Each load captures its owner, slot and focus. */
export function useContextualLookupUi(options: ContextualLookupUiContext | undefined, root: RefObject<HTMLElement | null>) {
    const latest = useRef(options)
    latest.current = options
    const control = useRef<{ handle?: ContextualLookupUiHandle | undefined; ticket?: object | undefined; explicitLoad?: boolean }>({}).current
    const [phase, setPhase] = useState(0)
    const retire = useCallback((): void => {
        control.ticket = undefined
        control.explicitLoad = false
        const old = control.handle
        control.handle = undefined
        old?.retire()
    }, [control])
    const cancelPending = useCallback(() => control.handle?.cancelPending(), [control])
    const suspend = useCallback((): void => {
        cancelPending()
        if (!control.ticket) return
        control.ticket = undefined
        control.explicitLoad = true
        setPhase(3)
    }, [control, cancelPending])
    const bind = (context: ContextualLookupUiContext, element: HTMLElement): ContextualLookupUiOptions => ({
        ...context, root: element, current: () => latest.current?.owner === context.owner && root.current === element && element.isConnected && latest.current.current(),
    })
    const load = useCallback((allowFocus = false): void => {
        const context = latest.current, element = root.current
        if (!context || !element || !context.current() || control.handle) return
        const ticket = {}
        control.ticket = ticket
        const tree = element.getRootNode() as Document | ShadowRoot, origin = tree.activeElement
        setPhase(1)
        void loadContextualLookupUi().then(api => {
            const now = latest.current
            if (control.ticket !== ticket || now?.owner !== context.owner || root.current !== element || !element.isConnected || !now.current()) return
            const mounted = api.mount(bind(now, element))
            if (typeof mounted?.update !== 'function' || typeof mounted.cancelPending !== 'function' || typeof mounted.retire !== 'function') {
                mounted?.retire?.()
                throw new Error('Contextual lookup UI is unavailable')
            }
            if (control.ticket !== ticket || latest.current?.owner !== context.owner || !now.current()) { mounted.retire(); return }
            control.handle = mounted
            control.ticket = undefined
            now.onControl?.(cancelPending, mounted)
            setPhase(0)
            if (allowFocus && now.mode === 'quick' && tree.activeElement === origin) {
                if (now.focusIdentity) element.querySelector<HTMLElement>('.ai-card__lookup-identity')?.focus()
            }
        }).catch(() => {
            if (control.ticket !== ticket || latest.current?.owner !== context.owner) return
            control.ticket = undefined
            control.explicitLoad = true
            setPhase(2)
        })
    }, [root, control, cancelPending])
    useLayoutEffect(() => {
        retire()
        setPhase(0)
        // Register before load: a pending load has no mounted handle or onControl yet.
        if (options?.mode === 'quick') options.onSuspend?.(suspend)
        if (options) load(true)
        // Retry replaces a load ticket, while this layout effect still owns the handle.
        return () => { options?.onControl?.(undefined); if (options?.mode === 'quick') options.onSuspend?.(undefined); retire() }
    }, [options?.owner, !!options, load, retire, suspend])
    useLayoutEffect(() => {
        if (!options || !root.current) return
        if (control.handle) control.handle.update(bind(options, root.current))
        else if (!control.ticket && !control.explicitLoad && options.current()) load(true)
    })
    // The first load stays silent, so an opening surface does not flash a notice.
    return { phase, retrying: phase === 1 && !!control.explicitLoad, mounted: !!control.handle, retry: () => load(false), cancelPending, retire }
}
