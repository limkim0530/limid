import { useLayoutEffect, useRef, useState } from 'react'

interface FocusIntent {
    origin: HTMLButtonElement
    fallback(success: boolean): HTMLElement | null | undefined
    outcome?: boolean
}

interface ActionState {
    loading: boolean
    writing: boolean
    error?: unknown
}

/** Keep focus tied to an explicit write, including the first-page refresh after it commits. */
export function useRecordActions(client: object, state: ActionState) {
    const [confirmClear, setConfirmClear] = useState(false)
    const [operating, setOperating] = useState(false)
    const clearButton = useRef<HTMLButtonElement>(null)
    const confirmButton = useRef<HTMLButtonElement>(null)
    const clearGroup = useRef<HTMLDivElement>(null)
    const retryButton = useRef<HTMLButtonElement>(null)
    const active = useRef<object | undefined>(undefined)
    const busy = useRef(false)
    const confirming = useRef(false)
    const focusClear = useRef(false)
    const focusIntent = useRef<FocusIntent | undefined>(undefined)

    useLayoutEffect(() => {
        const owner = {}
        active.current = owner
        confirming.current = false
        busy.current = false
        setConfirmClear(false)
        setOperating(false)
        const moved = (event: FocusEvent): void => {
            if (focusIntent.current && event.target !== focusIntent.current.origin && event.target !== document.body) focusIntent.current = undefined
        }
        document.addEventListener('focusin', moved)
        return () => {
            active.current = undefined
            focusIntent.current = undefined
            focusClear.current = false
            document.removeEventListener('focusin', moved)
        }
    }, [client])
    useLayoutEffect(() => {
        if (focusClear.current) {
            focusClear.current = false
            const target = confirmClear ? confirmButton.current : clearButton.current
            target?.focus()
        }
        const intent = focusIntent.current
        if (intent?.outcome === undefined || state.loading || state.writing || operating) return
        focusIntent.current = undefined
        if (document.activeElement !== intent.origin && document.activeElement !== document.body) return
        const target = state.error !== undefined ? retryButton.current : intent.fallback(intent.outcome)
        target?.focus()
    })

    function changeConfirmation(next: boolean, focus = false): void {
        if (confirming.current === next) return
        confirming.current = next
        focusClear.current = focus
        setConfirmClear(next)
    }
    function dismiss(): void {
        focusIntent.current = undefined
        if (!busy.current) changeConfirmation(false)
    }
    function cancelClear(): void {
        if (busy.current) return
        changeConfirmation(false, document.activeElement === document.body || clearGroup.current?.contains(document.activeElement))
    }
    async function run(origin: HTMLButtonElement, operation: () => Promise<boolean>, fallback: FocusIntent['fallback'], clear = false): Promise<void> {
        const owner = active.current
        if (!owner || busy.current || state.writing || state.error !== undefined || clear && !confirming.current) return
        busy.current = true
        setOperating(true)
        const intent: FocusIntent = { origin, fallback }
        focusIntent.current = intent
        try {
            const success = await operation()
            if (active.current !== owner) return
            if (clear && success) changeConfirmation(false)
            intent.outcome = success
        } finally {
            if (active.current === owner) {
                busy.current = false
                setOperating(false)
            }
        }
    }

    return {
        confirmClear, operating, clearButton, confirmButton, clearGroup, retryButton,
        ownsFocus: () => focusIntent.current !== undefined,
        isBusy: () => !active.current || busy.current || state.writing || state.error !== undefined,
        showClear: () => changeConfirmation(true, true), cancelClear, dismiss, run,
    }
}
