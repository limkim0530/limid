import { useEffect, useLayoutEffect, useRef } from 'react'
import type { SettingsVisibleScope } from './general-section-context'

interface SettingsFocusAttempt {
    source: unknown
    lifecycle: object | undefined
    trigger: HTMLElement | undefined
    restore: boolean
    moved: boolean
    visible: SettingsVisibleScope | undefined
    target?: () => HTMLElement | null | undefined
}

/** Restore only this explicit button's focus after its disabled/disappearing DOM commits. */
export function canFocusSettingsTarget(target: HTMLElement | null | undefined): target is HTMLElement {
    return target !== undefined && target !== null && target.isConnected && !target.matches(':disabled') && !target.closest('[hidden], [inert]')
}

export function useSettingsFocus(source: unknown, visible?: SettingsVisibleScope) {
    const sourceRef = useRef(source)
    sourceRef.current = source
    const lifecycleRef = useRef<object | undefined>(undefined)
    const attemptRef = useRef<SettingsFocusAttempt | undefined>(undefined)
    useLayoutEffect(() => {
        const lifecycle = {}
        lifecycleRef.current = lifecycle
        return () => {
            if (lifecycleRef.current === lifecycle) {
                lifecycleRef.current = undefined
                attemptRef.current = undefined
            }
        }
    }, [source])
    useEffect(() => {
        const moved = (event: FocusEvent): void => {
            const attempt = attemptRef.current
            if (attempt && event.target !== attempt.trigger && event.target !== document.body) attempt.moved = true
        }
        document.addEventListener('focusin', moved)
        return () => document.removeEventListener('focusin', moved)
    }, [])
    useLayoutEffect(() => {
        const attempt = attemptRef.current
        if (!attempt?.target) return
        attemptRef.current = undefined
        if (!attempt.restore || attempt.moved || attempt.visible?.current() === false || sourceRef.current !== attempt.source || lifecycleRef.current !== attempt.lifecycle
            || (document.activeElement !== document.body && document.activeElement !== attempt.trigger)) return
        const target = attempt.target()
        if (canFocusSettingsTarget(target)) target.focus()
    })
    return {
        capture(trigger?: HTMLElement): SettingsFocusAttempt {
            const attempt = { source, lifecycle: lifecycleRef.current, trigger, restore: trigger !== undefined && document.activeElement === trigger, moved: false, visible }
            attemptRef.current = attempt
            return attempt
        },
        complete(attempt: SettingsFocusAttempt, target: () => HTMLElement | null | undefined): void {
            if (attemptRef.current === attempt) attempt.target = target
        },
    }
}
