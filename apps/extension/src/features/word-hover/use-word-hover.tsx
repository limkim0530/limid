import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react'
import { loadWordHover } from './load-word-hover'
import type { WordHoverHandle, WordHoverOptions } from './word-hover-api'

type Options = Omit<WordHoverOptions, 'root'>
/** Small React bridge; all word geometry, timers, cache, client and popup DOM live in the optional script. */
export function useWordHover(options: Options | undefined, root: RefObject<HTMLElement | null>) {
    const latest = useRef(options)
    latest.current = options
    const control = useRef<{ handle?: WordHoverHandle | undefined; ticket?: object | undefined }>({}).current
    const retire = useCallback(() => { control.ticket = undefined; const old = control.handle; control.handle = undefined; old?.retire() }, [control])
    const dismiss = useCallback(() => control.handle?.dismiss(), [control])
    const bind = (context: Options, element: HTMLElement): WordHoverOptions => ({ ...context, root: element, current: () => latest.current?.owner === context.owner && latest.current.current() })
    useLayoutEffect(() => {
        const element = root.current
        if (!options || !element) return
        const ticket = {}
        control.ticket = ticket
        const load = (): void => {
            if (control.ticket !== ticket || !latest.current?.current()) return
            void loadWordHover().then(api => {
                const now = latest.current
                if (control.ticket !== ticket || now?.owner !== options.owner || root.current !== element || !now.current()) return
                const mounted = api.mount(bind(now, element))
                if (typeof mounted.update !== 'function' || typeof mounted.dismiss !== 'function' || typeof mounted.retire !== 'function') {
                    if (typeof mounted.retire === 'function') mounted.retire()
                    throw new Error()
                }
                control.handle = mounted
            }).catch(() => {
                // A fresh entry may retry a failed script. Never replay the triggering pointer.
                if (control.ticket === ticket) element.addEventListener('pointerenter', load, { once: true })
            })
        }
        load()
        return () => {
            element.removeEventListener('pointerenter', load)
            if (control.ticket === ticket) retire()
        }
    }, [options?.owner, !!options, root, control, retire])
    useLayoutEffect(() => { if (options && root.current) control.handle?.update(bind(options, root.current)) })
    return { retire, dismiss, enabled: !!options }
}
