interface ShortcutEvent {
    key: string
    ctrlKey: boolean
    metaKey: boolean
    altKey: boolean
    shiftKey: boolean
    isComposing: boolean
    defaultPrevented: boolean
    target: EventTarget | null
    composedPath?(): EventTarget[]
}

const EDITABLE = 'input, textarea, select, [role="combobox"], [role="listbox"], [contenteditable]:not([contenteditable="false"])'
const eventPath = (event: { target: EventTarget | null; composedPath?(): EventTarget[] }): EventTarget[] => event.composedPath?.() ?? (event.target ? [event.target] : [])
function editing(path: EventTarget[]): boolean {
    return path.some(node => node instanceof Element && !!node.closest(EDITABLE))
}

/** Inspect actual Shadow descendants, rather than the retargeted host. */
export function navigationShortcut(event: ShortcutEvent): -1 | 1 | undefined {
    if (event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey || (!event.ctrlKey && !event.metaKey) || editing(eventPath(event))) return undefined
    return event.key === '[' ? -1 : event.key === ']' ? 1 : undefined
}

/** Own the entire physical press, including releases after the task or focus changed. */
export function installSideButtonNavigation({ surface, additionalSurface, navigate, focus, enabled = () => true }: {
    surface: HTMLElement
    additionalSurface?: HTMLElement
    navigate: (direction: -1 | 1) => boolean
    focus: () => void
    enabled?: () => boolean
}): () => void {
    const doc = surface.ownerDocument
    const win = doc.defaultView
    let stopped = false
    let press: { button: number; pointerId: number } | undefined
    let cleanupTimer: ReturnType<typeof setTimeout> | undefined
    const clear = (): void => { press = undefined; clearTimeout(cleanupTimer); cleanupTimer = undefined }
    const release = (): void => {
        clearTimeout(cleanupTimer)
        // Chromium emits auxclick in this event turn. No-auxclick environments still release their record.
        cleanupTimer = setTimeout(clear, 0)
    }
    const down = (event: PointerEvent): void => {
        clear()
        if (stopped || event.pointerType !== 'mouse' || event.defaultPrevented || !event.cancelable || !enabled()
            || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return
        const direction = event.button === 3 ? -1 : event.button === 4 ? 1 : undefined
        const path = eventPath(event)
        if (direction === undefined || !(path.includes(surface) || additionalSurface && path.includes(additionalSurface)) || editing(path) || !navigate(direction)) return
        event.preventDefault()
        press = { button: event.button, pointerId: event.pointerId }
        focus()
    }
    const up = (event: PointerEvent): void => {
        if (press?.button !== event.button || press.pointerId !== event.pointerId) return
        event.preventDefault()
        release()
    }
    const mouse = (event: MouseEvent): void => {
        if (event.button !== press?.button) return
        event.preventDefault()
        if (event.type === 'auxclick') clear()
        else if (event.type === 'mouseup') release()
    }
    const cancel = (event: PointerEvent): void => { if (press?.pointerId === event.pointerId) clear() }
    doc.addEventListener('pointerdown', down, true)
    doc.addEventListener('pointerup', up, true)
    doc.addEventListener('pointercancel', cancel, true)
    doc.addEventListener('mousedown', mouse, true)
    doc.addEventListener('mouseup', mouse, true)
    doc.addEventListener('auxclick', mouse, true)
    win?.addEventListener('blur', clear)
    win?.addEventListener('pagehide', clear)
    return () => {
        if (stopped) return
        stopped = true
        clear()
        doc.removeEventListener('pointerdown', down, true)
        doc.removeEventListener('pointerup', up, true)
        doc.removeEventListener('pointercancel', cancel, true)
        doc.removeEventListener('mousedown', mouse, true)
        doc.removeEventListener('mouseup', mouse, true)
        doc.removeEventListener('auxclick', mouse, true)
        win?.removeEventListener('blur', clear)
        win?.removeEventListener('pagehide', clear)
    }
}
