import { isEditableNode, isIgnoredNode, isTextControl, type TextControl } from './selection-snapshot'

/** Mirrors MAX_HISTORY_RESULT_LENGTH; type-only consumers keep this code in the Kernel. */
export const SELECTION_WRITEBACK_LIMIT = 400_000
/** How long a page may take to apply a handled paste before the write counts as refused. */
export const EDITOR_WRITE_SETTLE_MS = 500

export type SelectionWritebackFailure = 'unavailable' | 'too-long' | 'invalid-result' | 'rejected'
export type SelectionWritebackResult = { ok: true } | { ok: false; reason: SelectionWritebackFailure }
export type ReplaceSelection = (text: string) => Promise<SelectionWritebackResult>

/**
 * Writes a result at the page's live caret. The Kernel follows the last editable caret or selection of this document:
 * focus moving into the extension's own UI keeps it, focus moving anywhere else in the page re-reads it. Any selection
 * qualifies, whatever it spans; a collapsed caret receives an insertion. Quick only learns whether a caret exists and
 * asks for a write; no element, offset or field content leaves the Kernel.
 */
export interface SelectionWriteback {
    /** True while this document has an editable caret or selection the result can be written to. */
    available: () => boolean
    /** Called whenever `available()` may have changed. */
    subscribe: (listener: () => void) => () => void
    /** Replaces the selection at the caret, or inserts at a collapsed caret, through the page's own editing path. */
    replace: ReplaceSelection
    revoke(): void
}

type CaretTarget = { kind: 'control'; element: TextControl } | { kind: 'editable'; element: HTMLElement; range: Range }

const ok: SelectionWritebackResult = { ok: true }
const fail = (reason: SelectionWritebackFailure): SelectionWritebackResult => ({ ok: false, reason })
const WHITESPACE = /[\s\u00a0]/

function deepActiveElement(doc: Document): Element | null {
    let current = doc.activeElement
    while (current?.shadowRoot?.activeElement) current = current.shadowRoot.activeElement
    return current
}

/** Chrome exposes a selection inside an open shadow root only through that root. */
function selectionFor(element: Element): Selection | null {
    const root = element.getRootNode()
    const scoped = root instanceof ShadowRoot ? (root as ShadowRoot & { getSelection?: () => Selection | null }).getSelection?.() : undefined
    return scoped ?? element.ownerDocument.getSelection()
}

function writableControl(element: Element): element is TextControl {
    return isTextControl(element) && !element.readOnly && !element.matches(':disabled')
}

function contains(element: HTMLElement, range: AbstractRange): boolean {
    return element.contains(range.startContainer) && element.contains(range.endContainer)
}

function sameRange(a: AbstractRange, b: AbstractRange): boolean {
    return a.startContainer === b.startContainer && a.startOffset === b.startOffset && a.endContainer === b.endContainer && a.endOffset === b.endOffset
}

/** Double-click word selection often takes the following space; keep the spaces around the selected text. */
function trimmedRange(range: Range): Range | undefined {
    if (range.collapsed) return undefined
    const next = range.cloneRange()
    const { startContainer: start, endContainer: end } = next
    if (start instanceof Text) {
        let offset = next.startOffset
        while (offset < start.length && (start !== end || offset < next.endOffset) && WHITESPACE.test(start.data.charAt(offset))) offset += 1
        next.setStart(start, offset)
    }
    if (end instanceof Text) {
        let offset = next.endOffset
        while (offset > 0 && (start !== end || offset > next.startOffset) && WHITESPACE.test(end.data.charAt(offset - 1))) offset -= 1
        next.setEnd(end, offset)
    }
    return sameRange(next, range) ? undefined : next
}

/** Editors sync their own selection from `selectionchange`, which the browser queues after a programmatic change. */
function selectionSettled(doc: Document): Promise<void> {
    return new Promise((resolve) => {
        const done = (): void => { clearTimeout(timer); doc.removeEventListener('selectionchange', done); resolve() }
        const timer = setTimeout(done, 50)
        doc.addEventListener('selectionchange', done)
    })
}

export function createSelectionWriteback(options: {
    ownHostTagNames: readonly string[]
    isAllowed: () => boolean
}): SelectionWriteback {
    const doc = document
    let target: CaretTarget | undefined
    let revoked = false
    let writing = false
    // The user last pressed or focused the card, so focus falling back to <body> is not a page click.
    let inOwnUi = false
    let reported = false
    let focusCheck: ReturnType<typeof setTimeout> | undefined
    const listeners = new Set<() => void>()

    const ownUi = (node: unknown): boolean => node instanceof Element && options.ownHostTagNames.includes(node.localName)
    const usable = (current: CaretTarget | undefined): current is CaretTarget => !!current && current.element.isConnected
        && current.element.ownerDocument === doc && !isIgnoredNode(current.element, options.ownHostTagNames)
        && (current.kind === 'control' ? writableControl(current.element) : isEditableNode(current.element) && contains(current.element, current.range))
    const available = (): boolean => !revoked && options.isAllowed() && usable(target)
    const publish = (): void => {
        const next = available()
        if (next === reported) return
        reported = next
        for (const listener of [...listeners]) listener()
    }

    const read = (): void => {
        if (revoked) return
        // Focus inside the card, a press on its unfocusable parts, or focus dropped from a card control that disappeared
        // keeps the page caret the user left.
        const top = doc.activeElement
        if (ownUi(top)) inOwnUi = true
        else if (!inOwnUi || top !== doc.body && top !== null) {
            inOwnUi = false
            const active = deepActiveElement(doc)
            if (!active || isIgnoredNode(active, options.ownHostTagNames)) target = undefined
            else if (isTextControl(active)) target = writableControl(active) ? { kind: 'control', element: active } : undefined
            else if (active instanceof HTMLElement && isEditableNode(active)) {
                const selection = selectionFor(active)
                const range = selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : undefined
                if (range && contains(active, range)) target = { kind: 'editable', element: active, range: range.cloneRange() }
                else if (target?.element !== active) target = undefined
            } else target = undefined
        }
        publish()
    }

    const onPress = (event: Event): void => { inOwnUi = event.composedPath().some(ownUi) }
    // Losing focus to nothing (a click on plain page text) drops the caret; a blurred window keeps it.
    const onFocusOut = (): void => {
        clearTimeout(focusCheck)
        focusCheck = setTimeout(() => { if (doc.hasFocus()) read() }, 0)
    }
    // Only an editing region needs its moving caret; focus events alone decide when a caret is gone.
    const onSelectionChange = (): void => {
        const active = deepActiveElement(doc)
        if (!ownUi(doc.activeElement) && active instanceof HTMLElement && !isTextControl(active) && isEditableNode(active)) read()
    }
    doc.addEventListener('pointerdown', onPress, true)
    doc.addEventListener('focusin', read, true)
    doc.addEventListener('focusout', onFocusOut, true)
    doc.addEventListener('selectionchange', onSelectionChange)
    read()

    const writeControl = async (control: TextControl, raw: string): Promise<SelectionWritebackResult> => {
        const text = control instanceof HTMLInputElement ? raw.replace(/[^\S\n]*\n\s*/g, ' ') : raw
        control.focus({ preventScroll: true })
        if (deepActiveElement(doc) !== control) return fail('unavailable')
        const original = control.value
        let { selectionStart: start, selectionEnd: end } = control
        if (start === null || end === null) return fail('unavailable')
        while (start < end && WHITESPACE.test(original.charAt(start))) start += 1
        while (end > start && WHITESPACE.test(original.charAt(end - 1))) end -= 1
        if (start !== control.selectionStart || end !== control.selectionEnd) control.setSelectionRange(start, end)
        if (control.maxLength >= 0 && original.length - (end - start) + text.length > control.maxLength) return fail('too-long')
        // Native editing keeps the browser undo stack and lets framework-controlled fields see a real input event.
        // eslint-disable-next-line @typescript-eslint/no-deprecated -- Chrome's native insertText is required for undo; setRangeText does not create an undo entry.
        const inserted = doc.execCommand('insertText', false, text)
        await Promise.resolve()
        if (control.value !== original || original.slice(start, end) === text) return ok
        if (inserted || !control.isConnected) return fail('rejected')
        control.setRangeText(text, start, end, 'end')
        control.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: text }))
        await Promise.resolve()
        return control.value !== original ? ok : fail('rejected')
    }

    const writeEditable = async (element: HTMLElement, saved: Range, text: string): Promise<SelectionWritebackResult> => {
        element.focus({ preventScroll: true })
        const selection = selectionFor(element)
        if (!selection || !isEditableNode(element) || !contains(element, saved)) return fail('unavailable')
        // Focus can move the caret (or the card may hold the selection); restore the last caret seen in the editor.
        const live = selection.rangeCount > 0 ? selection.getRangeAt(0) : undefined
        const wanted = trimmedRange(saved) ?? saved
        if (!live || !sameRange(live, wanted)) {
            selection.removeAllRanges()
            selection.addRange(wanted.cloneRange())
            await selectionSettled(doc)
            if (revoked || selection.rangeCount === 0 || !sameRange(selection.getRangeAt(0), wanted)) return fail('unavailable')
        }
        const anchor = selection.anchorNode
        const origin = (anchor instanceof Element ? anchor : anchor?.parentElement) ?? element
        return new Promise((resolve) => {
            let settled = false
            const finish = (result: SelectionWritebackResult): void => {
                if (settled) return
                settled = true
                clearTimeout(timer)
                observer.disconnect()
                resolve(result)
            }
            // Editors may apply a handled paste a little later; an unchanged editor after this counts as a refusal.
            const timer = setTimeout(() => finish(fail('rejected')), EDITOR_WRITE_SETTLE_MS)
            const observer = new MutationObserver(() => finish(ok))
            observer.observe(element, { subtree: true, childList: true, characterData: true })
            let handled = false
            if (text.includes('\n')) {
                // Rich editors build paragraphs from a plain-text paste through their own model and history.
                const clipboardData = new DataTransfer()
                clipboardData.setData('text/plain', text)
                const paste = new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true, composed: true })
                origin.dispatchEvent(paste)
                handled = paste.defaultPrevented
            }
            // eslint-disable-next-line @typescript-eslint/no-deprecated -- Chrome's native insertText keeps the editor's undo stack.
            if (!handled && !doc.execCommand('insertText', false, text)) finish(fail('rejected'))
        })
    }

    return {
        available,
        subscribe(listener) {
            listeners.add(listener)
            return () => { listeners.delete(listener) }
        },
        revoke() {
            if (revoked) return
            revoked = true
            target = undefined
            clearTimeout(focusCheck)
            doc.removeEventListener('pointerdown', onPress, true)
            doc.removeEventListener('focusin', read, true)
            doc.removeEventListener('focusout', onFocusOut, true)
            doc.removeEventListener('selectionchange', onSelectionChange)
            publish()
            listeners.clear()
        },
        async replace(raw) {
            if (writing || !available() || !target) return fail('unavailable')
            if (typeof raw !== 'string') return fail('invalid-result')
            const text = raw.replace(/\r\n?/g, '\n').trim()
            if (!text || text.length > SELECTION_WRITEBACK_LIMIT) return fail('invalid-result')
            const current = target
            writing = true
            try {
                return current.kind === 'control' ? await writeControl(current.element, text) : await writeEditable(current.element, current.range, text)
            } catch {
                return fail('rejected')
            } finally {
                writing = false
            }
        },
    }
}
