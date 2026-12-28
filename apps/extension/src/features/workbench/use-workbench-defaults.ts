import type { WorkbenchSettings } from '@limid/contracts'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useSettingsFocus } from '../settings/use-settings-focus'

type AppliedDefaults = 'applied' | 'current' | 'unavailable'
interface Lifecycle { current(): boolean }
interface DefaultsOptions {
    source: unknown
    owner: { captureLifecycle(): Lifecycle }
    getWindow(): number | undefined
    getToken(): number
    isCurrent(token: number): boolean
    eligible(): boolean
    different: boolean
    readSettings(): boolean
    apply(settings: WorkbenchSettings): AppliedDefaults
}
interface DefaultsFeedback { kind: AppliedDefaults; current(): boolean }
interface DefaultsOperation {
    current(): boolean
    focus: ReturnType<ReturnType<typeof useSettingsFocus>['capture']>
    target: () => HTMLElement | null | undefined
}

/** The task intent survives newer settings reads, while their shared owner chooses the reply. */
export function useWorkbenchDefaults(options: DefaultsOptions) {
    const latest = useRef(options)
    latest.current = options
    const operation = useRef<DefaultsOperation | undefined>(undefined)
    const feedbackRef = useRef<DefaultsFeedback | undefined>(undefined)
    const [pending, setPending] = useState(false)
    const [feedback, setFeedback] = useState<DefaultsFeedback>()
    const visible = useMemo(() => ({ current: () => latest.current.eligible() }), [])
    const focus = useSettingsFocus(options.source, visible)
    const focusRef = useRef(focus)
    focusRef.current = focus
    const retire = useCallback((): void => {
        operation.current = undefined
        feedbackRef.current = undefined
        setPending(false)
        setFeedback(undefined)
    }, [])

    const request = useCallback((trigger: HTMLElement, target: DefaultsOperation['target']): boolean => {
        const current = latest.current
        if (!current.eligible() || operation.current?.current()) return false
        const source = current.source, lifecycle = current.owner.captureLifecycle(), windowId = current.getWindow(), token = current.getToken()
        if (!lifecycle.current() || windowId === undefined || !current.isCurrent(token)) return false
        const attempt: DefaultsOperation = {
            current: () => operation.current === attempt && lifecycle.current() && latest.current.source === source
                && latest.current.getWindow() === windowId && latest.current.isCurrent(token) && latest.current.eligible(),
            focus: focusRef.current.capture(trigger), target,
        }
        operation.current = attempt
        feedbackRef.current = undefined
        setFeedback(undefined)
        setPending(true)
        if (!current.readSettings()) { retire(); return false }
        return true
    }, [retire])

    const accept = useCallback((settings: WorkbenchSettings): boolean => {
        const attempt = operation.current
        if (!attempt) return false
        if (!attempt.current()) { retire(); return false }
        const current = latest.current, source = current.source, lifecycle = current.owner.captureLifecycle(), windowId = current.getWindow()
        // Consume before the atomic edit retires task feedback. Its new token owns the success.
        operation.current = undefined
        setPending(false)
        const kind = current.apply(settings), token = current.getToken()
        const next: DefaultsFeedback = { kind, current: () => lifecycle.current() && latest.current.source === source
            && latest.current.getWindow() === windowId && latest.current.isCurrent(token) && latest.current.eligible() }
        feedbackRef.current = next
        setFeedback(next)
        focusRef.current.complete(attempt.focus, attempt.target)
        return true
    }, [retire])

    const fail = useCallback((): boolean => {
        const attempt = operation.current
        if (!attempt) return false
        if (!attempt.current()) { retire(); return false }
        operation.current = undefined
        setPending(false)
        feedbackRef.current = undefined
        setFeedback(undefined)
        focusRef.current.complete(attempt.focus, attempt.target)
        return true
    }, [retire])

    useLayoutEffect(() => {
        retire()
        return () => { operation.current = undefined; feedbackRef.current = undefined }
    }, [options.source, retire])
    useLayoutEffect(() => {
        if (operation.current && !operation.current.current()) { retire(); return }
        const current = feedbackRef.current
        if (current && (!current.current() || current.kind !== 'unavailable' && options.different)) {
            feedbackRef.current = undefined
            setFeedback(undefined)
        }
    })
    useEffect(() => {
        window.addEventListener('pagehide', retire)
        return () => window.removeEventListener('pagehide', retire)
    }, [retire])

    return { request, accept, fail, retire, busy: pending && operation.current?.current() === true,
        feedback: feedback && feedbackRef.current === feedback && feedback.current() ? feedback.kind : undefined }
}
