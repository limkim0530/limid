import type { LookupTicket, SourceLookupUiOptions } from './contextual-lookup-ui-api'
import { createAutoLookupController } from './auto-lookup-controller'
import { captureDisplayLookup } from './quick-display-lookup'
import { selectionKeyRelease, startsKeySelection, type SelectionKeyPress } from './selection-keys'

/** Native local events are evidence of a completed selection. select itself is never evidence. */
export function bindLookupGestures(field: HTMLTextAreaElement, read: () => SourceLookupUiOptions, waiting: (waiting: boolean) => void) {
    const controller = createAutoLookupController(waiting), doc = field.ownerDocument
    let composing = false, pointer: { id: number; before: string | undefined } | undefined
    let keyboard: SelectionKeyPress & { before: string | undefined } | undefined
    const current = (): boolean => {
        const options = read(), tree = field.getRootNode() as Document | ShadowRoot
        return options.current() && options.canQuery() && !!options.automatic?.get() && field.isConnected && !field.disabled
            && doc.visibilityState !== 'hidden' && tree.activeElement === field && !field.closest('[hidden]')
            && (!field.checkVisibility || field.checkVisibility()) && !composing
    }
    const capture = (): LookupTicket | undefined => {
        if (!current()) return
        const ticket = captureDisplayLookup(field, read())
        return ticket ? { key: ticket.key, current: () => current() && ticket.current(), submit: () => ticket.submit() } : undefined
    }
    const cancel = (): void => { pointer = undefined; keyboard = undefined; controller.cancel() }
    const gesture = (before: string | undefined): void => {
        const ticket = capture()
        if (!ticket) { controller.cancel(); return }
        if (ticket.key !== before) controller.arm(ticket)
        else controller.revalidate()
    }
    const cleanups: (() => void)[] = []
    const on = <K extends keyof HTMLElementEventMap>(name: K, callback: (event: HTMLElementEventMap[K]) => void, useCapture = false): void => {
        field.addEventListener(name, callback, useCapture)
        cleanups.push(() => field.removeEventListener(name, callback, useCapture))
    }
    on('pointerdown', event => {
        cancel()
        if (event.isTrusted && event.isPrimary && event.button === 0 && event.target === field) pointer = { id: event.pointerId, before: captureDisplayLookup(field, read())?.key }
    })
    on('pointerup', event => {
        const started = pointer
        pointer = undefined
        if (started && event.isTrusted && event.isPrimary && event.button === 0 && event.pointerId === started.id && event.target === field) gesture(started.before)
    })
    on('pointercancel', cancel)
    on('keydown', event => {
        if ((event.ctrlKey || event.metaKey) && /^[cxva]$/i.test(event.key) || event.key === 'Tab' || event.isComposing || event.key === 'Process') { cancel(); return }
        if (!startsKeySelection(event)) return
        controller.cancel()
        // Without a release in between, further presses still belong to the selection the first one started from.
        const before = keyboard?.command && event.metaKey ? keyboard.before : capture()?.key
        keyboard = { key: event.key, command: event.metaKey, before }
    }, true)
    on('keyup', event => {
        const started = keyboard, release = selectionKeyRelease(started, event)
        if (release === 'held') return
        keyboard = undefined
        if (started && release === 'complete' && event.isTrusted && (!event.altKey || event.shiftKey) && !event.isComposing && !composing) gesture(started.before)
    })
    on('select', () => controller.revalidate())
    for (const event of ['blur', 'copy', 'cut', 'paste', 'contextmenu', 'input'] as const) on(event, cancel)
    on('compositionstart', () => { composing = true; cancel() })
    on('compositionend', () => { composing = false; cancel() })
    doc.addEventListener('visibilitychange', cancel)
    cleanups.push(() => doc.removeEventListener('visibilitychange', cancel))
    return {
        update(): void { controller.setEnabled(read().automatic?.get() ?? false); controller.revalidate() },
        cancel,
        retire(): void { cancel(); controller.retire(); cleanups.splice(0).forEach(cleanup => cleanup()) },
    }
}
