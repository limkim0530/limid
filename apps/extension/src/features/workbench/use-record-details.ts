import { useLayoutEffect, useRef, useState, type MouseEvent } from 'react'

export interface RecordOpenScope {
    id: string
    current(): boolean
    focus(): void
}

export function recordPreview(text: string, limit: number): string {
    if (text.length <= limit) return text
    const last = text.charCodeAt(limit - 1)
    return text.slice(0, last >= 0xd800 && last <= 0xdbff ? limit - 1 : limit) + '…'
}

interface DetailRecord { id: string }

/** Captured actions can only use this disclosure and its current saved contents. */
export function useRecordDetails<T extends DetailRecord>(
    client: object,
    getItems: () => readonly T[],
    sameContent: (before: T, after: T) => boolean,
    fallback: (id: string) => HTMLElement | null | undefined,
) {
    const [id, setId] = useState<string>()
    const selection = useRef<{ item: T; button: HTMLButtonElement } | undefined>(undefined)
    const clientRef = useRef(client)
    clientRef.current = client
    const active = useRef(false)
    const focusedInDetail = useRef(false)

    useLayoutEffect(() => {
        active.current = true
        if (selection.current) {
            selection.current = undefined
            setId(undefined)
        }
        return () => { active.current = false }
    }, [client])

    const close = (focus = false): void => {
        const previous = selection.current
        if (!previous) return
        const focused = document.activeElement
        const region = previous.button.closest('.record-item')?.querySelector('.record-details')
        const reclaimFocus = focus && (region?.contains(focused) === true || focused === document.body && focusedInDetail.current)
        selection.current = undefined
        focusedInDetail.current = false
        setId(undefined)
        if (reclaimFocus) {
            (previous.button.isConnected ? previous.button : fallback(previous.item.id))?.focus()
        }
    }
    useLayoutEffect(() => {
        const previous = selection.current
        if (!previous) return
        const live = getItems().find(item => item.id === previous.item.id)
        if (!live) { close(true); return }
        if (!sameContent(previous.item, live)) {
            selection.current = { ...previous, item: live }
        }
    })

    function toggle(event: MouseEvent<HTMLButtonElement>, item: T): void {
        if (!active.current || clientRef.current !== client || !getItems().some(row => row.id === item.id)) return
        if (selection.current?.item.id === item.id) { close(); return }
        close()
        selection.current = { item, button: event.currentTarget }
        setId(item.id)
    }

    function capture(item: T, origin: HTMLButtonElement): RecordOpenScope | undefined {
        const captured = selection.current
        const current = (): boolean => {
            if (!captured || !active.current || selection.current !== captured || clientRef.current !== client || captured.item.id !== item.id) return false
            const live = getItems().find(row => row.id === item.id)
            return !!live && sameContent(item, live)
        }
        if (!current()) return
        return {
            id: item.id, current,
            focus: () => {
                if (!current()) return
                if (origin.isConnected && !origin.disabled) origin.focus()
                else if (captured?.button.isConnected) captured.button.focus()
                else fallback(item.id)?.focus()
            },
        }
    }

    return {
        id, close, toggle, capture,
        invalidate: () => { if (selection.current) selection.current = { ...selection.current } },
        focusEntered: () => { focusedInDetail.current = true },
        focusLeft: () => { focusedInDetail.current = false },
    }
}
