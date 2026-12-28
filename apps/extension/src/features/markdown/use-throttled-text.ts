import { useEffect, useRef, useState } from 'react'

export interface ThrottleOptions {
    /** While true, updates are coalesced to one per `intervalMs`. While false, the latest value is returned synchronously. */
    active: boolean
    intervalMs?: number
}

/**
 * Streaming throttle for expensive renderers. Terminal states (`active: false`)
 * always see the newest text immediately.
 */
export function useThrottledText(text: string, { active, intervalMs = 60 }: ThrottleOptions): string {
    const [shown, setShown] = useState(text)
    const latest = useRef(text)
    const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
    const lastFlush = useRef(0)
    latest.current = text

    useEffect(() => {
        if (!active) {
            if (timer.current !== undefined) {
                clearTimeout(timer.current)
                timer.current = undefined
            }
            setShown(text)
            lastFlush.current = Date.now()
            return
        }
        if (timer.current !== undefined) return
        const elapsed = Date.now() - lastFlush.current
        const wait = Math.max(0, intervalMs - elapsed)
        timer.current = setTimeout(() => {
            timer.current = undefined
            lastFlush.current = Date.now()
            setShown(latest.current)
        }, wait)
    }, [text, active, intervalMs])

    useEffect(() => () => {
        if (timer.current !== undefined) clearTimeout(timer.current)
    }, [])

    return active ? shown : text
}
