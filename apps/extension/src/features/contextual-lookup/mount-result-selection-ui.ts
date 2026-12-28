import { bindSelectionHeight, revealSelectionBar } from './lookup-candidate-boundary'
import type { ContextualLookupUiHandle, ContextualLookupUiOptions, LookupTicket } from './contextual-lookup-ui-api'
import { createAutoLookupController } from './auto-lookup-controller'
import { contextualLookupText } from './contextual-lookup-messages'
import { nativeResultSelection, readResultSelection, sameResultRange, type ResultSelection } from './result-selection'
import { selectionKeyRelease, startsKeySelection, type SelectionKeyPress } from './selection-keys'

type Options = Extract<ContextualLookupUiOptions, { mode: 'result' }>

/** Owns one operation slot and transient intent; only the surface can accept a translation. */
export function mountResultSelectionUi(initial: Options): ContextualLookupUiHandle {
    let options = initial, retired = false, blocked = false, consumed: string | undefined
    const { root, owner } = initial, body = initial.view.body, doc = body.ownerDocument
    const tree = body.getRootNode() as Document | ShadowRoot
    const cleanups: (() => void)[] = []
    let candidate: { selection: ResultSelection; ticket: LookupTicket } | undefined
    let pointer: { id: number; before?: string | undefined } | undefined
    let keyboard: SelectionKeyPress | undefined
    let waiting = false
    const row = doc.createElement('div'), preview = doc.createElement('span'), query = doc.createElement('button'), cancel = doc.createElement('button'), status = doc.createElement('p')
    row.className = 'selection-bar result-selection'; preview.className = 'selection-preview'
    query.className = 'ai-btn'; cancel.className = 'ai-btn ai-btn--icon selection-cancel'
    query.type = cancel.type = 'button'
    status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite')
    row.append(preview, query, cancel, status); root.append(row)
    const text = (key: Parameters<typeof contextualLookupText>[1]) => contextualLookupText(options.locale, key)
    const live = (): boolean => !retired && !blocked && root.isConnected && body.isConnected && options.current() && options.canQuery()
        && doc.visibilityState !== 'hidden' && !body.closest('[hidden]') && (!body.checkVisibility || body.checkVisibility())
    const render = (failure?: string): void => {
        row.hidden = !candidate && !failure
        preview.hidden = query.hidden = cancel.hidden = !candidate
        preview.textContent = candidate ? Array.from(candidate.selection.text).slice(0, 80).join('') : ''
        query.textContent = text('selectionAction'); query.disabled = !candidate || candidate.selection.key === consumed
        cancel.setAttribute('aria-label', cancel.title = text('selectionCancel'))
        status.textContent = failure ?? (waiting ? text('selectionWaiting') : '')
        status.hidden = !status.textContent
        if (!row.hidden) revealSelectionBar(candidate ? query : row)
    }
    const controller = createAutoLookupController(value => { waiting = value; render() })
    const cancelWaiting = (): void => { pointer = undefined; keyboard = undefined; controller.cancel() }
    const clear = (): void => { cancelWaiting(); candidate = undefined; render() }
    const current = (value: typeof candidate): boolean => {
        if (!value || !live() || !value.ticket.current()) return false
        const actual = readResultSelection(body)
        return !!actual && 'range' in actual && actual.text === value.selection.text && sameResultRange(actual.range, value.selection.range)
    }
    const refresh = (): void => {
        if (!live()) { clear(); return }
        const actual = readResultSelection(body)
        if (!actual || 'failure' in actual) {
            clear()
            if (actual) render(text(actual.failure === 'limit' ? 'selectionLimit' : actual.failure === 'math' ? 'selectionMath' : 'selectionUnavailable'))
            return
        }
        if (actual.text === candidate?.selection.text && sameResultRange(actual.range, candidate.selection.range) && candidate.ticket.current()) {
            controller.revalidate(); return
        }
        controller.cancel()
        const ticket = options.view.capture(actual.text)
        candidate = ticket ? { selection: actual, ticket } : undefined
        render()
    }
    const submit = (value = candidate): boolean => {
        if (!current(value) || !value || consumed === value.selection.key) return false
        consumed = value.selection.key
        cancelWaiting()
        const ticket = value.ticket
        candidate = undefined; render()
        return ticket.submit()
    }
    const gesture = (before: string | undefined): void => {
        refresh()
        const value = candidate
        if (!value || value.selection.key === before || consumed === value.selection.key) return
        controller.arm({ key: value.selection.key, current: () => current(value), submit: () => submit(value) })
    }
    const on = (target: EventTarget, name: string, handler: EventListener, capture = false): void => {
        target.addEventListener(name, handler, capture)
        cleanups.push(() => target.removeEventListener(name, handler, capture))
    }
    const height = bindSelectionHeight(root, event => event.isPrimary && event.button === 0)
    on(tree, 'pointerdown', event => {
        const value = event as PointerEvent, path = event.composedPath()
        if (path.includes(root)) { cancelWaiting(); return }
        if (!path.includes(body)) { blocked = true; clear(); return }
        blocked = false
        const before = candidate?.selection.key
        clear(); options.view.onSelectionStart()
        if (value.isTrusted && value.isPrimary && value.button === 0) pointer = { id: value.pointerId, before }
    }, true)
    on(tree, 'pointerup', event => {
        const value = event as PointerEvent, started = pointer
        pointer = undefined
        if (started && value.isTrusted && value.isPrimary && value.button === 0 && value.pointerId === started.id) gesture(started.before)
        else refresh()
    })
    on(tree, 'pointercancel', clear)
    on(tree, 'keydown', event => {
        const value = event as KeyboardEvent, path = event.composedPath()
        if (!path.includes(body) && !path.includes(root)) return
        if (value.key === 'Escape' && !value.isComposing && dismiss()) { event.preventDefault(); event.stopPropagation(); return }
        if ((value.ctrlKey || value.metaKey) && /^[cxva]$/i.test(value.key) || value.key === 'Tab' || value.isComposing || value.key === 'Process') { cancelWaiting(); return }
        if (!path.includes(body) || !startsKeySelection(value)) return
        blocked = false
        const before = candidate?.selection.key
        cancelWaiting(); options.view.onSelectionStart()
        keyboard = { key: value.key, command: value.metaKey, before }
    }, true)
    on(tree, 'keyup', event => {
        const value = event as KeyboardEvent, started = keyboard, release = selectionKeyRelease(started, value)
        if (release === 'held') return
        keyboard = undefined
        if (started && release === 'complete' && value.isTrusted && !value.isComposing) gesture(started.before)
    })
    on(tree, 'focusin', event => {
        if (event.composedPath().includes(body)) return
        if (event.composedPath().includes(root)) { cancelWaiting(); return }
        blocked = true; clear()
    }, true)
    for (const name of ['copy', 'cut', 'paste', 'contextmenu']) on(tree, name, cancelWaiting, true)
    on(tree, 'compositionstart', () => { blocked = true; clear() }, true)
    on(tree, 'compositionend', clear, true)
    const changed = (): void => { if (pointer || keyboard) controller.revalidate(); else refresh() }
    on(doc, 'selectionchange', changed)
    if (tree !== doc) on(tree, 'selectionchange', changed)
    on(doc, 'pointerdown', event => { if (!event.composedPath().includes(body) && !event.composedPath().includes(root)) { blocked = true; clear() } }, true)
    on(doc, 'visibilitychange', () => { blocked = true; clear() })
    if (doc.defaultView) {
        on(doc.defaultView, 'blur', () => { blocked = true; clear() })
        on(doc.defaultView, 'pagehide', clear)
    }
    on(query, 'pointerdown', event => { if ((event as PointerEvent).button === 0) event.preventDefault() })
    on(query, 'click', () => { submit() })
    const dismiss = (): boolean => {
        const value = candidate
        if (!value) return false
        const selection = nativeResultSelection(body)
        if (selection?.rangeCount === 1 && sameResultRange(selection.getRangeAt(0), value.selection.range)) selection.removeAllRanges()
        clear(); body.focus({ preventScroll: true }); return true
    }
    on(cancel, 'click', dismiss)
    controller.setEnabled(options.automatic?.get() ?? false)
    refresh() // Loading or restoring can recover a manual selection, never an automatic gesture.
    return {
        update(next) {
            if (retired || next.mode !== 'result' || next.owner !== owner || next.root !== root || next.view.body !== body) return
            options = next; controller.setEnabled(options.automatic?.get() ?? false); refresh()
        },
        cancelPending: clear,
        dismiss,
        retire() { if (retired) return; height.retire(); clear(); retired = true; controller.retire(); cleanups.splice(0).forEach(cleanup => cleanup()); row.remove() },
    }
}
